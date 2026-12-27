import { FilterError } from './filter-error.ts';

export type PredictorParameters = {
  readonly predictor: number;
  readonly colors: number;
  readonly bitsPerComponent: number;
  readonly columns: number;
};

const NO_PREDICTOR = 1;
const TIFF_PREDICTOR = 2;
const FIRST_PNG_PREDICTOR = 10;
const LAST_PNG_PREDICTOR = 15;
const MAX_COLORS = 32;
const BITS_PER_BYTE = 8;
const BITS_PER_WORD = 16;
const BYTES_PER_WORD = BITS_PER_WORD / BITS_PER_BYTE;
const PNG_TAG_BYTES = 1;
const LAST_PNG_TAG = 4;

export type PredictorPlan = {
  readonly kind: 'png' | 'tiff';
  readonly colors: number;
  readonly bitsPerComponent: number;
  readonly columns: number;
  readonly pixelBytes: number;
  readonly rowBytes: number;
  readonly stride: number;
};

export function planPredictor(parameters: PredictorParameters): PredictorPlan | undefined {
  const { predictor, colors, bitsPerComponent, columns } = parameters;
  if (predictor === NO_PREDICTOR) return undefined;

  const isPng =
    Number.isInteger(predictor) &&
    predictor >= FIRST_PNG_PREDICTOR &&
    predictor <= LAST_PNG_PREDICTOR;
  if (!isPng && predictor !== TIFF_PREDICTOR) {
    throw new FilterError(`El predictor ${predictor} no es válido`);
  }
  if (!Number.isInteger(colors) || colors < 1 || colors > MAX_COLORS) {
    throw new FilterError(`El número de colores del predictor debe estar entre 1 y ${MAX_COLORS}`);
  }
  if (![1, 2, 4, BITS_PER_BYTE, BITS_PER_WORD].includes(bitsPerComponent)) {
    throw new FilterError('El número de bits por componente del predictor no es válido');
  }
  if (!Number.isSafeInteger(columns) || columns < 1) {
    throw new FilterError('El número de columnas del predictor no es válido');
  }

  const bitsPerPixel = colors * bitsPerComponent;
  const rowBytes =
    Math.floor(columns / BITS_PER_BYTE) * bitsPerPixel +
    Math.ceil(((columns % BITS_PER_BYTE) * bitsPerPixel) / BITS_PER_BYTE);
  if (!Number.isSafeInteger(rowBytes)) {
    throw new FilterError('El tamaño de la fila del predictor supera el límite seguro');
  }
  return {
    kind: isPng ? 'png' : 'tiff',
    colors,
    bitsPerComponent,
    columns,
    pixelBytes: Math.max(1, Math.ceil(bitsPerPixel / BITS_PER_BYTE)),
    rowBytes,
    stride: isPng ? rowBytes + PNG_TAG_BYTES : rowBytes,
  };
}

export function undoPredictor(
  input: Uint8Array,
  parameters: PredictorParameters,
  damaged = false,
): Uint8Array {
  const plan = planPredictor(parameters);
  if (plan === undefined) return input;
  const { stride } = plan;
  if (input.length > 0 && input.length < stride) {
    throw new FilterError('Los datos del predictor contienen una fila incompleta');
  }
  const whole = input.subarray(0, input.length - (input.length % stride));
  const data = damaged && plan.kind === 'png' ? rowsBeforeInvalidTag(whole, stride) : whole;
  if (data.length === 0) return data;

  if (plan.kind === 'png') return undoPng(data, plan);
  const output = new Uint8Array(data);
  undoTiffRows(output, plan);
  return output;
}

export function unfilterPngRow(
  tag: number,
  row: Uint8Array,
  previous: Uint8Array,
  pixelBytes: number,
): boolean {
  switch (tag) {
    case 0:
      return true;
    case 1:
      undoPngSub(row, pixelBytes);
      return true;
    case 2:
      undoPngUp(row, previous);
      return true;
    case 3:
      undoPngAverage(row, previous, pixelBytes);
      return true;
    case 4:
      undoPngPaeth(row, previous, pixelBytes);
      return true;
    default:
      return false;
  }
}

function rowsBeforeInvalidTag(data: Uint8Array, stride: number): Uint8Array {
  for (let row = 0; row < data.length; row += stride) {
    if ((data[row] ?? 0) > LAST_PNG_TAG) return data.subarray(0, row);
  }
  return data;
}

export function undoTiffRows(output: Uint8Array, plan: PredictorPlan): void {
  const { rowBytes, columns, colors, bitsPerComponent: bits } = plan;
  if (bits === BITS_PER_BYTE) {
    for (let row = 0; row < output.length; row += rowBytes) {
      for (let index = row + colors; index < row + rowBytes; index++) {
        output[index] = (output[index] ?? 0) + (output[index - colors] ?? 0);
      }
    }
  } else if (bits === BITS_PER_WORD) {
    undoTiffWords(output, rowBytes, colors * BYTES_PER_WORD);
  } else {
    undoTiffPacked(output, rowBytes, columns * colors, colors, bits);
  }
}

function undoTiffWords(output: Uint8Array, rowBytes: number, pixelBytes: number): void {
  const words = new DataView(output.buffer, output.byteOffset, output.byteLength);
  for (let row = 0; row < output.length; row += rowBytes) {
    for (let index = row + pixelBytes; index < row + rowBytes; index += BYTES_PER_WORD) {
      words.setUint16(index, words.getUint16(index) + words.getUint16(index - pixelBytes));
    }
  }
}

function undoTiffPacked(
  output: Uint8Array,
  rowBytes: number,
  samplesPerRow: number,
  colors: number,
  bits: number,
): void {
  const mask = (1 << bits) - 1;
  const pixelBits = colors * bits;
  const rowBits = samplesPerRow * bits;
  for (let row = 0; row < output.length; row += rowBytes) {
    for (let bit = pixelBits; bit < rowBits; bit += bits) {
      const index = row + Math.floor(bit / BITS_PER_BYTE);
      const shift = BITS_PER_BYTE - bits - (bit % BITS_PER_BYTE);
      const previousBit = bit - pixelBits;
      const previousIndex = row + Math.floor(previousBit / BITS_PER_BYTE);
      const previousShift = BITS_PER_BYTE - bits - (previousBit % BITS_PER_BYTE);
      const currentByte = output[index] ?? 0;
      const sample = (currentByte >> shift) & mask;
      const previous = ((output[previousIndex] ?? 0) >> previousShift) & mask;
      output[index] = (currentByte & ~(mask << shift)) | (((sample + previous) & mask) << shift);
    }
  }
}

function undoPng(data: Uint8Array, plan: PredictorPlan): Uint8Array {
  const { rowBytes, pixelBytes, stride } = plan;
  const output = new Uint8Array((data.length / stride) * rowBytes);
  for (
    let inputRow = 0, outputRow = 0;
    inputRow < data.length;
    inputRow += stride, outputRow += rowBytes
  ) {
    const row = output.subarray(outputRow, outputRow + rowBytes);
    row.set(data.subarray(inputRow + PNG_TAG_BYTES, inputRow + stride));
    const previous = output.subarray(Math.max(0, outputRow - rowBytes), outputRow);
    const tag = data[inputRow] ?? 0;
    if (!unfilterPngRow(tag, row, previous, pixelBytes)) {
      throw new FilterError(`La etiqueta PNG ${tag} no es válida`);
    }
  }
  return output;
}

function undoPngSub(row: Uint8Array, pixelBytes: number): void {
  for (let index = pixelBytes; index < row.length; index++) {
    row[index] = (row[index] ?? 0) + (row[index - pixelBytes] ?? 0);
  }
}

function undoPngUp(row: Uint8Array, previous: Uint8Array): void {
  for (let index = 0; index < previous.length; index++) {
    row[index] = (row[index] ?? 0) + (previous[index] ?? 0);
  }
}

function undoPngAverage(row: Uint8Array, previous: Uint8Array, pixelBytes: number): void {
  for (let index = 0; index < row.length; index++) {
    const left = row[index - pixelBytes] ?? 0;
    const up = previous[index] ?? 0;
    row[index] = (row[index] ?? 0) + ((left + up) >> 1);
  }
}

function undoPngPaeth(row: Uint8Array, previous: Uint8Array, pixelBytes: number): void {
  for (let index = 0; index < row.length; index++) {
    const left = row[index - pixelBytes] ?? 0;
    const up = previous[index] ?? 0;
    const upperLeft = previous[index - pixelBytes] ?? 0;
    row[index] = (row[index] ?? 0) + paeth(left, up, upperLeft);
  }
}

function paeth(left: number, up: number, upperLeft: number): number {
  const estimate = left + up - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) return left;
  if (upDistance <= upperLeftDistance) return up;
  return upperLeft;
}
