import type { ChargeWork } from './charge-work.ts';
import { type Bitmap, createBitmap, fillSpan } from './bitmap.ts';
import { alignToByte, type BitReader, bitsLeft, createBitReader, readBit } from './bit-reader.ts';
import {
  type CodingLine,
  type CodingLines,
  createCodingLines,
  decodeOneDimensional,
  decodeTwoDimensional,
  resetLine,
} from './ccitt-rows.ts';
import { ImageError } from './image-error.ts';
import { MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS } from './image-limits.ts';

export type CcittParameters = {
  readonly k: number;
  readonly endOfLine: boolean;
  readonly encodedByteAlign: boolean;
  readonly columns: number;
  readonly rows: number;
  readonly endOfBlock: boolean;
  readonly blackIs1: boolean;
};

export type CcittImage = {
  readonly bitmap: Bitmap;
  readonly rows: number;
  readonly bytesRead: number;
  readonly problem: string | undefined;
};

const EOL_ZEROS = 11;
const END_OF_BLOCK_EOLS = 2;

export type CcittLimits = {
  readonly maxColumns: number;
  readonly maxPixels: number;
};

const OUTPUT_LIMITS: CcittLimits = {
  maxColumns: MAX_IMAGE_DIMENSION,
  maxPixels: MAX_IMAGE_PIXELS,
};

export function decodeCcitt(
  data: Uint8Array,
  parameters: CcittParameters,
  height: number,
  chargeWork?: ChargeWork,
  limits: CcittLimits = OUTPUT_LIMITS,
  workingLines?: CodingLines,
): CcittImage {
  const { columns } = parameters;
  checkSize(columns, height, limits);
  const bitmap = createBitmap(columns, height, 0, limits.maxPixels);
  const reader = createBitReader(data);
  const lines = workingLines ?? createCodingLines(columns);
  resetLine(lines.current, columns);
  resetLine(lines.previous, columns);
  const hasEndOfLine = parameters.endOfLine || consumeEndOfLine(createBitReader(data));
  const limit =
    !parameters.endOfBlock && parameters.rows > 0 ? Math.min(parameters.rows, height) : height;
  let row = 0;
  let previousDamaged = false;
  let problem: string | undefined;
  let ended = false;
  while (row < limit && !ended) {
    if (parameters.encodedByteAlign) alignRow(reader, hasEndOfLine);
    const start = skipEndOfLines(reader, parameters);
    if (start.eols >= END_OF_BLOCK_EOLS) {
      ended = true;
      break;
    }
    if (bitsLeft(reader) <= 0 || onlyPaddingLeft(reader)) {
      if (parameters.endOfBlock || parameters.rows > 0) {
        problem = `CCITT: faltan datos a partir de la fila ${row}`;
      }
      break;
    }
    chargeWork?.(columns);
    const rowData = reader.position;
    const twoDimensional = parameters.k < 0 || (parameters.k > 0 && start.tag === 0);
    const decoded = twoDimensional
      ? decodeTwoDimensional(reader, lines.current, lines.previous, columns)
      : decodeOneDimensional(reader, lines.current, columns);
    if (decoded && bitsLeft(reader) >= 0) {
      paintLine(bitmap, row, lines.current);
      swapLines(lines);
      previousDamaged = false;
      row += 1;
      continue;
    }
    problem = `CCITT: datos dañados en la fila ${row}`;
    if (parameters.k < 0 || !hasEndOfLine) break;
    reader.position = rowData;
    const found = seekEndOfLine(reader);
    chargeWork?.(Math.ceil((reader.position - rowData) / 8));
    if (!found) break;
    if (!previousDamaged) paintLine(bitmap, row, lines.previous);
    else resetLine(lines.previous, columns);
    previousDamaged = true;
    row += 1;
  }
  if (!ended && row === limit) skipEndOfLines(reader, parameters);
  const bytesRead = Math.min(data.length, Math.ceil(reader.position / 8));
  return { bitmap, rows: row, bytesRead, problem };
}

export function decodeCcittSamples(
  data: Uint8Array,
  parameters: CcittParameters,
  byteLength: number,
  chargeWork?: ChargeWork,
): { readonly data: Uint8Array; readonly problem: string | undefined } {
  const stride = Math.ceil(parameters.columns / 8);
  const height = stride > 0 ? Math.ceil(byteLength / stride) : 0;
  const { bitmap, problem } = decodeCcitt(data, parameters, height, chargeWork);
  const samples = bitmap.data;
  if (!parameters.blackIs1) {
    for (let index = 0; index < samples.length; index++) samples[index] = ~(samples[index] ?? 0);
  }
  return { data: samples, problem };
}

function alignRow(reader: BitReader, hasEndOfLine: boolean): void {
  if (hasEndOfLine) {
    const start = reader.position;
    const aligned = consumeEndOfLine(reader) && reader.position % 8 === 0;
    reader.position = start;
    if (aligned) return;
  }
  alignToByte(reader);
}

function checkSize(columns: number, height: number, limits: CcittLimits): void {
  if (!Number.isInteger(columns) || columns < 1 || columns > limits.maxColumns) {
    throw new ImageError(`CCITT: /Columns fuera de los límites: ${columns}`);
  }
  if (columns * height > limits.maxPixels) {
    throw new ImageError(`CCITT: la imagen supera los límites: ${columns} × ${height}`);
  }
}

function skipEndOfLines(
  reader: BitReader,
  parameters: CcittParameters,
): { readonly eols: number; readonly tag: number } {
  let eols = 0;
  let tag = 1;
  while (eols < END_OF_BLOCK_EOLS && consumeEndOfLine(reader)) {
    eols += 1;
    if (parameters.k > 0) tag = readBit(reader);
  }
  if (eols === 0 && parameters.k > 0) tag = readBit(reader);
  return { eols, tag };
}

function consumeEndOfLine(reader: BitReader): boolean {
  const start = reader.position;
  const end = reader.data.length * 8;
  let zeros = 0;
  while (reader.position < end) {
    if (readBit(reader) === 0) {
      zeros += 1;
      continue;
    }
    if (zeros >= EOL_ZEROS) return true;
    break;
  }
  reader.position = start;
  return false;
}

function seekEndOfLine(reader: BitReader): boolean {
  const end = reader.data.length * 8;
  let zeros = 0;
  while (reader.position < end) {
    if (readBit(reader) === 0) {
      zeros += 1;
      continue;
    }
    if (zeros >= EOL_ZEROS) {
      reader.position -= EOL_ZEROS + 1;
      return true;
    }
    zeros = 0;
  }
  return false;
}

function onlyPaddingLeft(reader: BitReader): boolean {
  if (bitsLeft(reader) >= 8) return false;
  const last = reader.data[reader.data.length - 1] ?? 0;
  return (last & ((1 << bitsLeft(reader)) - 1)) === 0;
}

function paintLine(bitmap: Bitmap, row: number, line: CodingLine): void {
  const rowStart = row * bitmap.stride;
  const { changes, count } = line;
  for (let index = 0; index < count; index += 2) {
    const end = index + 1 < count ? (changes[index + 1] ?? bitmap.width) : bitmap.width;
    fillSpan(bitmap.data, rowStart, changes[index] ?? 0, end);
  }
}

function swapLines(lines: CodingLines): void {
  const previous = lines.previous;
  lines.previous = lines.current;
  lines.current = previous;
}
