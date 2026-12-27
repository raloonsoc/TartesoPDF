import { ImageError } from './image-error.ts';
import {
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  MAX_JPX_COMPONENTS,
  MAX_JPX_PROGRESSIONS,
  MAX_JPX_TILES,
} from './image-limits.ts';
import { JpxDataError } from './jpx-budget.ts';
import { type ByteCursor, bytesLeft, cursorOf, readUint } from './jpx-bytes.ts';

export type ComponentSize = {
  readonly depth: number;
  readonly signed: boolean;
  readonly xStep: number;
  readonly yStep: number;
};

export type ImageSize = {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly tileX: number;
  readonly tileY: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly tilesWide: number;
  readonly tilesHigh: number;
  readonly components: readonly ComponentSize[];
};

export type CodingStyle = {
  readonly levels: number;
  readonly blockWidth: number;
  readonly blockHeight: number;
  readonly blockStyle: number;
  readonly reversible: boolean;
  readonly precincts: Uint8Array | undefined;
};

export type PacketStyle = {
  readonly order: number;
  readonly layers: number;
  readonly transform: boolean;
  readonly sop: boolean;
  readonly eph: boolean;
};

export type Quantization = {
  readonly guardBits: number;
  readonly derived: boolean;
  readonly exponents: Uint8Array;
  readonly mantissas: Uint16Array;
};

export type Progression = {
  readonly resolutionStart: number;
  readonly componentStart: number;
  readonly layerEnd: number;
  readonly resolutionEnd: number;
  readonly componentEnd: number;
  readonly order: number;
};

export type CodingParameters = {
  packet: PacketStyle | undefined;
  style: CodingStyle | undefined;
  readonly styles: Map<number, CodingStyle>;
  quantization: Quantization | undefined;
  readonly quantizations: Map<number, Quantization>;
  readonly shifts: Map<number, number>;
  progressions: Progression[];
};

const MAX_DEPTH = 16;
const MAX_LEVELS = 32;
const MAX_BLOCK_EXPONENT = 10;
const MAX_BLOCK_AREA_EXPONENT = 12;
const MAX_ORDER = 4;
const PRECINCTS_DEFINED = 1;
const SOP_MARKERS = 2;
const EPH_MARKERS = 4;
const HIGH_THROUGHPUT = 0x40;
const NO_QUANTIZATION = 0;
const DERIVED_QUANTIZATION = 1;
const EXPOUNDED_QUANTIZATION = 2;

export function emptyParameters(): CodingParameters {
  return {
    packet: undefined,
    style: undefined,
    styles: new Map(),
    quantization: undefined,
    quantizations: new Map(),
    shifts: new Map(),
    progressions: [],
  };
}

export function readSize(data: Uint8Array): ImageSize {
  const cursor = cursorOf(data);
  readUint(cursor, 2);
  const x1 = readUint(cursor, 4);
  const y1 = readUint(cursor, 4);
  const x0 = readUint(cursor, 4);
  const y0 = readUint(cursor, 4);
  const tileWidth = readUint(cursor, 4);
  const tileHeight = readUint(cursor, 4);
  const tileX = readUint(cursor, 4);
  const tileY = readUint(cursor, 4);
  const count = readUint(cursor, 2);
  const width = x1 - x0;
  const height = y1 - y0;
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new ImageError(`JPX: dimensiones fuera de los límites: ${width} × ${height}`);
  }
  const misplaced = tileX > x0 || tileY > y0 || tileX + tileWidth <= x0 || tileY + tileHeight <= y0;
  if (tileWidth < 1 || tileHeight < 1 || misplaced) {
    throw new ImageError('JPX: la rejilla de baldosas no es válida');
  }
  const tilesWide = Math.ceil((x1 - tileX) / tileWidth);
  const tilesHigh = Math.ceil((y1 - tileY) / tileHeight);
  if (tilesWide * tilesHigh > MAX_JPX_TILES) throw new ImageError('JPX: demasiadas baldosas');
  if (count < 1 || count > MAX_JPX_COMPONENTS) {
    throw new ImageError(`JPX: número de componentes no admitido: ${count}`);
  }
  const components = Array.from({ length: count }, () => readComponentSize(cursor));
  return { x0, y0, x1, y1, tileX, tileY, tileWidth, tileHeight, tilesWide, tilesHigh, components };
}

function readComponentSize(cursor: ByteCursor): ComponentSize {
  const precision = readUint(cursor, 1);
  const xStep = readUint(cursor, 1);
  const yStep = readUint(cursor, 1);
  const depth = (precision & 0x7f) + 1;
  if (depth > MAX_DEPTH) throw new ImageError(`JPX: profundidad de ${depth} bits no admitida`);
  if (xStep < 1 || yStep < 1) throw new ImageError('JPX: submuestreo no válido');
  return { depth, signed: precision >= 0x80, xStep, yStep };
}

export function readCodingDefault(data: Uint8Array, parameters: CodingParameters): void {
  const cursor = cursorOf(data);
  const flags = readUint(cursor, 1);
  const order = readUint(cursor, 1);
  const layers = readUint(cursor, 2);
  const transform = readUint(cursor, 1) === 1;
  if (order > MAX_ORDER) throw new JpxDataError('JPX: orden de progresión desconocido');
  if (layers < 1) throw new JpxDataError('JPX: no hay capas de calidad');
  parameters.packet = {
    order,
    layers,
    transform,
    sop: (flags & SOP_MARKERS) !== 0,
    eph: (flags & EPH_MARKERS) !== 0,
  };
  parameters.style = readStyle(cursor, (flags & PRECINCTS_DEFINED) !== 0);
}

export function readCodingComponent(
  data: Uint8Array,
  parameters: CodingParameters,
  componentBytes: number,
): void {
  const cursor = cursorOf(data);
  const component = readUint(cursor, componentBytes);
  const flags = readUint(cursor, 1);
  parameters.styles.set(component, readStyle(cursor, (flags & PRECINCTS_DEFINED) !== 0));
}

function readStyle(cursor: ByteCursor, definesPrecincts: boolean): CodingStyle {
  const levels = readUint(cursor, 1);
  const blockWidth = (readUint(cursor, 1) & 0x0f) + 2;
  const blockHeight = (readUint(cursor, 1) & 0x0f) + 2;
  const blockStyle = readUint(cursor, 1);
  const transform = readUint(cursor, 1);
  if (levels > MAX_LEVELS) throw new JpxDataError('JPX: demasiados niveles de descomposición');
  if (
    blockWidth > MAX_BLOCK_EXPONENT ||
    blockHeight > MAX_BLOCK_EXPONENT ||
    blockWidth + blockHeight > MAX_BLOCK_AREA_EXPONENT
  ) {
    throw new JpxDataError('JPX: tamaño de bloque de código no válido');
  }
  if ((blockStyle & HIGH_THROUGHPUT) !== 0) throw new ImageError('JPX: HTJ2K no está admitido');
  if (transform > 1) throw new ImageError('JPX: transformada no admitida');
  let precincts: Uint8Array | undefined;
  if (definesPrecincts) {
    precincts = Uint8Array.from({ length: levels + 1 }, () => readUint(cursor, 1));
    const empty = precincts.some((size, index) => index > 0 && ((size & 15) === 0 || size < 16));
    if (empty) throw new JpxDataError('JPX: tamaño de precinto no válido');
  }
  return { levels, blockWidth, blockHeight, blockStyle, reversible: transform === 1, precincts };
}

export function readQuantizationDefault(data: Uint8Array, parameters: CodingParameters): void {
  parameters.quantization = readQuantization(cursorOf(data));
}

export function readQuantizationComponent(
  data: Uint8Array,
  parameters: CodingParameters,
  componentBytes: number,
): void {
  const cursor = cursorOf(data);
  const component = readUint(cursor, componentBytes);
  parameters.quantizations.set(component, readQuantization(cursor));
}

function readQuantization(cursor: ByteCursor): Quantization {
  const header = readUint(cursor, 1);
  const kind = header & 0x1f;
  if (kind > EXPOUNDED_QUANTIZATION) throw new JpxDataError('JPX: cuantización desconocida');
  const size = kind === NO_QUANTIZATION ? 1 : 2;
  const count = Math.floor(bytesLeft(cursor) / size);
  if (count < 1 || count > 1 + 3 * MAX_LEVELS) {
    throw new JpxDataError('JPX: número de subbandas cuantizadas no válido');
  }
  const exponents = new Uint8Array(count);
  const mantissas = new Uint16Array(count);
  for (let index = 0; index < count; index++) {
    const value = readUint(cursor, size);
    exponents[index] = kind === NO_QUANTIZATION ? value >> 3 : value >> 11;
    mantissas[index] = kind === NO_QUANTIZATION ? 0 : value & 0x7ff;
  }
  return { guardBits: header >> 5, derived: kind === DERIVED_QUANTIZATION, exponents, mantissas };
}

export function readRegionShift(
  data: Uint8Array,
  parameters: CodingParameters,
  componentBytes: number,
): void {
  const cursor = cursorOf(data);
  const component = readUint(cursor, componentBytes);
  if (readUint(cursor, 1) !== 0) throw new ImageError('JPX: región de interés no admitida');
  parameters.shifts.set(component, readUint(cursor, 1));
}

export function readProgressions(
  data: Uint8Array,
  parameters: CodingParameters,
  componentBytes: number,
): void {
  const cursor = cursorOf(data);
  const count = Math.floor(data.length / (5 + 2 * componentBytes));
  if (parameters.progressions.length + count > MAX_JPX_PROGRESSIONS) {
    throw new ImageError('JPX: demasiados cambios de progresión');
  }
  for (let index = 0; index < count; index++) {
    const resolutionStart = readUint(cursor, 1);
    const componentStart = readUint(cursor, componentBytes);
    const layerEnd = readUint(cursor, 2);
    const resolutionEnd = readUint(cursor, 1);
    const componentEnd = readUint(cursor, componentBytes) || 256;
    const order = readUint(cursor, 1);
    if (order > MAX_ORDER) throw new JpxDataError('JPX: orden de progresión desconocido');
    parameters.progressions.push({
      resolutionStart,
      componentStart,
      layerEnd,
      resolutionEnd,
      componentEnd,
      order,
    });
  }
}
