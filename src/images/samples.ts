import { ImageError } from './image-error.ts';
import {
  MAX_BITS_PER_COMPONENT,
  MAX_DECLARED_IMAGE_DIMENSION,
  MAX_IMAGE_COMPONENTS,
  MAX_IMAGE_PIXELS,
  MAX_IMAGE_ROW_SAMPLES,
} from './image-limits.ts';

export type SampleOptions = {
  readonly width: number;
  readonly height: number;
  readonly bitsPerComponent: number;
  readonly components: number;
  readonly decode: readonly number[];
};

export type SampleImage = {
  readonly width: number;
  readonly height: number;
  readonly components: number;
  rows(): Iterator<Uint8Array>;
};

const MIN_BITS_PER_COMPONENT = 1;
const MIN_COMPONENTS = 1;
const MIN_DIMENSION = 1;
const BITS_PER_BYTE = 8;

export function unpackSamples(data: Uint8Array, options: SampleOptions): SampleImage {
  const { width, height, bitsPerComponent, components, decode } = options;
  if (decode.length !== components * 2) {
    throw new ImageError('La tabla /Decode no tiene dos entradas por componente');
  }
  for (const value of decode) {
    if (!Number.isFinite(value))
      throw new ImageError('La tabla /Decode contiene un valor no finito');
  }
  const rowBytes = measureRow(data, width, height, components, bitsPerComponent);
  const decodeValues = Float64Array.from(decode);
  return {
    width,
    height,
    components,
    rows() {
      return createRowReader(
        data,
        rowBytes,
        width,
        height,
        components,
        bitsPerComponent,
        decodeValues,
      );
    },
  };
}

export function unpackWideSamples(
  data: Uint8Array,
  width: number,
  height: number,
  components: number,
): { rows(): Iterator<Uint16Array> } {
  const rowBytes = measureRow(data, width, height, components, MAX_BITS_PER_COMPONENT);
  return {
    rows() {
      let rowIndex = 0;
      return {
        next(): IteratorResult<Uint16Array> {
          if (rowIndex >= height) return { done: true, value: undefined };
          const row = unpackWideRow(data, rowIndex * rowBytes, width * components);
          rowIndex += 1;
          return { done: false, value: row };
        },
      };
    },
  };
}

export function unpackWideRow(data: Uint8Array, start: number, count: number): Uint16Array {
  const row = new Uint16Array(count);
  for (let index = 0; index < count; index++) {
    const offset = start + index * 2;
    row[index] = ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0);
  }
  return row;
}

export function completeTruncatedRows(
  data: Uint8Array,
  width: number,
  height: number,
  components: number,
  bitsPerComponent: number,
  maxBytes: number,
): { readonly data: Uint8Array; readonly rows: number } {
  const rowBytes = measureRowSize(width, height, components, bitsPerComponent);
  const totalBytes = rowBytes * height;
  if (data.length >= totalBytes || totalBytes > maxBytes) return { data, rows: height };
  const complete = new Uint8Array(totalBytes);
  complete.set(data);
  return { data: complete, rows: Math.floor(data.length / rowBytes) };
}

function measureRow(
  data: Uint8Array,
  width: number,
  height: number,
  components: number,
  bitsPerComponent: number,
): number {
  const rowBytes = measureRowSize(width, height, components, bitsPerComponent);
  const totalBytes = rowBytes * height;
  if (!Number.isSafeInteger(totalBytes) || data.length < totalBytes) {
    throw new ImageError(
      `Los datos de imagen están truncados: se esperaban ${totalBytes} bytes y hay ${data.length}`,
    );
  }
  return rowBytes;
}

function measureRowSize(
  width: number,
  height: number,
  components: number,
  bitsPerComponent: number,
): number {
  validateDimensions(width, height);
  if (
    !Number.isInteger(bitsPerComponent) ||
    bitsPerComponent < MIN_BITS_PER_COMPONENT ||
    bitsPerComponent > MAX_BITS_PER_COMPONENT
  ) {
    throw new ImageError(`Bits por componente no admitidos: ${bitsPerComponent}`);
  }
  if (
    !Number.isInteger(components) ||
    components < MIN_COMPONENTS ||
    components > MAX_IMAGE_COMPONENTS
  ) {
    throw new ImageError(`Número de componentes no admitido: ${components}`);
  }
  checkRowSamples(width, components);
  const rowBits = width * components * bitsPerComponent;
  if (!Number.isSafeInteger(rowBits)) throw new ImageError('Ancho de fila de imagen desbordado');
  return Math.ceil(rowBits / BITS_PER_BYTE);
}

export function checkRowSamples(width: number, components: number): void {
  if (width * components > MAX_IMAGE_ROW_SAMPLES) {
    throw new ImageError(`La imagen supera el tope de ${MAX_IMAGE_ROW_SAMPLES} muestras por fila`);
  }
}

function validateDimensions(width: number, height: number): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < MIN_DIMENSION ||
    height < MIN_DIMENSION
  ) {
    throw new ImageError(`Dimensiones de imagen no válidas: ${width} × ${height}`);
  }
  if (
    width > MAX_DECLARED_IMAGE_DIMENSION ||
    height > MAX_DECLARED_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new ImageError(`La imagen supera los límites admitidos: ${width} × ${height}`);
  }
}

function createRowReader(
  data: Uint8Array,
  rowBytes: number,
  width: number,
  height: number,
  components: number,
  bitsPerComponent: number,
  decode: Float64Array,
): Iterator<Uint8Array> {
  let rowIndex = 0;
  return {
    next(): IteratorResult<Uint8Array> {
      if (rowIndex >= height) return { done: true, value: undefined };
      const row = unpackRow(
        data,
        rowIndex * rowBytes,
        width * components,
        bitsPerComponent,
        components,
        decode,
      );
      rowIndex += 1;
      return { done: false, value: row };
    },
  };
}

export function unpackRow(
  data: Uint8Array,
  rowStart: number,
  sampleCount: number,
  bitsPerComponent: number,
  components: number,
  decode: Float64Array,
): Uint8Array {
  if (bitsPerComponent === BITS_PER_BYTE && keepsSamples(decode)) {
    const row = data.slice(rowStart, rowStart + sampleCount);
    if (row.length === sampleCount) return row;
  }
  const output = new Uint8Array(sampleCount);
  if (bitsPerComponent === BITS_PER_BYTE) {
    for (let index = 0; index < sampleCount; index++) {
      const component = index % components;
      const normalized = (data[rowStart + index] ?? 0) / 255;
      output[index] = applyDecode(normalized, component, decode, 255);
    }
    return output;
  }
  if (bitsPerComponent === 16) {
    for (let index = 0; index < sampleCount; index++) {
      const offset = rowStart + index * 2;
      const sample = ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0);
      const component = index % components;
      output[index] = applyDecode(sample / 65535, component, decode, 255);
    }
    return output;
  }
  if (bitsPerComponent === 1 && components === 1) {
    unpackBilevel(data, rowStart, output, decode);
    return output;
  }
  const maxSample = (1 << bitsPerComponent) - 1;
  let bitPosition = rowStart * 8;
  for (let index = 0; index < sampleCount; index++) {
    let sample = 0;
    for (let bit = 0; bit < bitsPerComponent; bit++) {
      const byte = Math.floor(bitPosition / 8);
      const shift = 7 - (bitPosition % 8);
      sample = (sample << 1) | (((data[byte] ?? 0) >> shift) & 1);
      bitPosition += 1;
    }
    const component = index % components;
    output[index] = applyDecode(sample / maxSample, component, decode, 255);
  }
  return output;
}

function keepsSamples(decode: Float64Array): boolean {
  for (let index = 0; index < decode.length; index++) {
    if (decode[index] !== index % 2) return false;
  }
  return true;
}

function unpackBilevel(
  data: Uint8Array,
  rowStart: number,
  output: Uint8Array,
  decode: Float64Array,
): void {
  const clear = applyDecode(0, 0, decode, 255);
  const set = applyDecode(1, 0, decode, 255);
  const count = output.length;
  let byte = 0;
  for (let index = 0; index < count; index++) {
    if ((index & 7) === 0) byte = data[rowStart + (index >> 3)] ?? 0;
    output[index] = (byte & (0x80 >> (index & 7))) === 0 ? clear : set;
  }
}

export function applyDecode(
  normalized: number,
  component: number,
  decode: Float64Array,
  outputMax: number,
): number {
  const low = decode[component * 2] ?? 0;
  const high = decode[component * 2 + 1] ?? 1;
  return Math.round(clamp01(low + normalized * (high - low)) * outputMax);
}

function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}
