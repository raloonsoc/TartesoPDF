import { type BitReader, peekBits, readBit } from './bit-reader.ts';
import {
  BLACK_RUNS,
  RUN_LENGTH_SHIFT,
  RUN_LOOKUP_BITS,
  RUN_MASK,
  TERMINATING_LIMIT,
  WHITE_RUNS,
} from './ccitt-codes.ts';

export type CodingLine = {
  readonly changes: Int32Array;
  count: number;
};

export type CodingLines = {
  current: CodingLine;
  previous: CodingLine;
};

type Cursor = {
  position: number;
  color: number;
};

const SENTINELS = 4;
const EXTENSION_1D_CODE = 0b000000001111;
const EXTENSION_1D_BITS = 12;
const EXTENSION_2D_CODE = 0b0000001111;
const EXTENSION_2D_BITS = 10;
const LONGEST_EXIT_ZEROS = 10;
const SHORTEST_EXIT_ZEROS = 6;
const WHITE_ONLY_ZEROS = 5;

const PASS = 4;
const HORIZONTAL = 5;
const INVALID = 6;

export function codingLineBytes(columns: number): number {
  return (columns + SENTINELS) * Int32Array.BYTES_PER_ELEMENT;
}

function createCodingLine(columns: number): CodingLine {
  const line = { changes: new Int32Array(columns + SENTINELS), count: 0 };
  closeLine(line, columns);
  return line;
}

export function resetLine(line: CodingLine, columns: number): void {
  line.count = 0;
  closeLine(line, columns);
}

export function closeLine(line: CodingLine, columns: number): void {
  line.changes.fill(columns, line.count, line.count + SENTINELS);
}

export function decodeOneDimensional(
  reader: BitReader,
  line: CodingLine,
  columns: number,
): boolean {
  line.count = 0;
  const cursor = { position: 0, color: 0 };
  while (cursor.position < columns) {
    const run = readRun(reader, cursor.color);
    if (run >= 0) {
      cursor.position += run;
      if (cursor.position > columns) return false;
      pushChange(line, cursor.position, columns);
      cursor.color ^= 1;
      continue;
    }
    if (peekBits(reader, EXTENSION_1D_BITS) !== EXTENSION_1D_CODE) return false;
    reader.position += EXTENSION_1D_BITS;
    if (!decodeUncompressed(reader, line, cursor, columns)) return false;
  }
  closeLine(line, columns);
  return true;
}

export function decodeTwoDimensional(
  reader: BitReader,
  line: CodingLine,
  reference: CodingLine,
  columns: number,
): boolean {
  line.count = 0;
  const cursor = { position: -1, color: 0 };
  const above = reference.changes;
  let index = 0;
  while (cursor.position < columns) {
    while (index > 0 && (above[index - 1] ?? 0) > cursor.position) index -= 1;
    while ((above[index] ?? columns) <= cursor.position && (above[index] ?? columns) < columns) {
      index += 1;
    }
    const first = (index & 1) === cursor.color ? index : index + 1;
    const below = above[first] ?? columns;
    const mode = readMode(reader);
    if (mode === PASS) {
      cursor.position = above[first + 1] ?? columns;
    } else if (mode === HORIZONTAL) {
      const start = Math.max(cursor.position, 0);
      const firstRun = readRun(reader, cursor.color);
      const secondRun = readRun(reader, cursor.color ^ 1);
      if (firstRun < 0 || secondRun < 0 || start + firstRun + secondRun > columns) return false;
      pushChange(line, start + firstRun, columns);
      pushChange(line, start + firstRun + secondRun, columns);
      cursor.position = start + firstRun + secondRun;
    } else if (mode !== INVALID) {
      const change = below + mode;
      if (change < Math.max(cursor.position, 0) || change > columns) return false;
      pushChange(line, change, columns);
      cursor.position = change;
      cursor.color ^= 1;
    } else {
      if (peekBits(reader, EXTENSION_2D_BITS) !== EXTENSION_2D_CODE) return false;
      reader.position += EXTENSION_2D_BITS;
      cursor.position = Math.max(cursor.position, 0);
      if (!decodeUncompressed(reader, line, cursor, columns)) return false;
    }
  }
  closeLine(line, columns);
  return true;
}

function pushChange(line: CodingLine, position: number, columns: number): void {
  if (position >= columns) return;
  if (line.count > 0 && line.changes[line.count - 1] === position) {
    line.count -= 1;
    return;
  }
  line.changes[line.count] = position;
  line.count += 1;
}

function readMode(reader: BitReader): number {
  const code = peekBits(reader, 7);
  if (code >= 0b1000000) return consume(reader, 1, 0);
  if (code >= 0b0110000) return consume(reader, 3, 1);
  if (code >= 0b0100000) return consume(reader, 3, -1);
  if (code >= 0b0010000) return consume(reader, 3, HORIZONTAL);
  if (code >= 0b0001000) return consume(reader, 4, PASS);
  if (code >= 0b0000110) return consume(reader, 6, 2);
  if (code >= 0b0000100) return consume(reader, 6, -2);
  if (code === 0b0000011) return consume(reader, 7, 3);
  if (code === 0b0000010) return consume(reader, 7, -3);
  return INVALID;
}

function consume(reader: BitReader, bits: number, mode: number): number {
  reader.position += bits;
  return mode;
}

function readRun(reader: BitReader, color: number): number {
  const lookup = color === 0 ? WHITE_RUNS : BLACK_RUNS;
  const limit = reader.data.length * 8;
  let total = 0;
  while (reader.position < limit) {
    const entry = lookup[peekBits(reader, RUN_LOOKUP_BITS)] ?? 0;
    if (entry === 0) return -1;
    reader.position += entry >>> RUN_LENGTH_SHIFT;
    const run = entry & RUN_MASK;
    total += run;
    if (run < TERMINATING_LIMIT) return total;
  }
  return -1;
}

function decodeUncompressed(
  reader: BitReader,
  line: CodingLine,
  cursor: Cursor,
  columns: number,
): boolean {
  const limit = reader.data.length * 8;
  while (reader.position < limit) {
    let zeros = 0;
    while (readBit(reader) === 0) {
      zeros += 1;
      if (zeros > LONGEST_EXIT_ZEROS) return false;
    }
    const exit = zeros >= SHORTEST_EXIT_ZEROS;
    const white = exit ? zeros - SHORTEST_EXIT_ZEROS : zeros;
    if (white > 0) setColor(line, cursor, 0, columns);
    cursor.position += white;
    if (exit) {
      setColor(line, cursor, readBit(reader), columns);
      return cursor.position <= columns;
    }
    if (zeros < WHITE_ONLY_ZEROS) {
      setColor(line, cursor, 1, columns);
      cursor.position += 1;
    }
    if (cursor.position > columns) return false;
  }
  return false;
}

function setColor(line: CodingLine, cursor: Cursor, color: number, columns: number): void {
  if (color === cursor.color) return;
  pushChange(line, cursor.position, columns);
  cursor.color = color;
}

export function createCodingLines(columns: number): CodingLines {
  return { current: createCodingLine(columns), previous: createCodingLine(columns) };
}
