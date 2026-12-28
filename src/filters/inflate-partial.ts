import { OutputBuffer } from './output-buffer.ts';

const ZLIB_HEADER_BYTES = 2;
const DEFLATE_METHOD = 8;
const HEADER_CHECK = 31;
const PRESET_DICTIONARY = 0x20;
const STORED_BLOCK = 0;
const FIXED_BLOCK = 1;
const DYNAMIC_BLOCK = 2;
const END_OF_BLOCK = 256;
const FIRST_LENGTH_SYMBOL = 257;
const MAX_CODE_BITS = 15;
const SYMBOL_SHIFT = 4;
const LENGTH_MASK = 15;
const LITERAL_CODES = 288;
const FIXED_DISTANCE_CODES = 30;
const MAX_WINDOW_EXPONENT = 7;
const MAX_LITERAL_CODES = 286;
const MAX_DISTANCE_CODES = 30;
const WORK_PER_REPORT = 1 << 12;
const SYMBOLS_PER_METER = 1 << 10;
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
];
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DISTANCE_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DISTANCE_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];

export type PartialInflate = {
  readonly output: Uint8Array;
  readonly flushed: boolean;
};

type HuffmanTable = {
  readonly entries: Uint16Array;
  readonly bits: number;
};

export type BlockTables = {
  readonly literals: HuffmanTable;
  readonly distances: HuffmanTable;
};

type BlockOutput = {
  readonly length: number;
  push(byte: number): void;
  append(bytes: Uint8Array): void;
  repeatFrom(start: number, count: number): void;
};

export class BrokenDeflate extends Error {
  override readonly name = 'BrokenDeflate';
}

export class Meter {
  private units = 0;
  private position = 0;

  constructor(private readonly work: (units: number) => void) {}

  consume(position: number, units = 0): void {
    const consumed = position - this.position;
    this.position = position;
    this.add(units + consumed);
  }

  add(units: number): void {
    this.units += units;
    if (this.units >= WORK_PER_REPORT) this.report();
  }

  report(): void {
    const { units } = this;
    this.units = 0;
    this.work(units);
  }
}

export class BitReader {
  position = 0;
  private buffer = 0;
  private count = 0;

  constructor(private readonly data: Uint8Array) {}

  get exhausted(): boolean {
    return this.position === this.data.length && this.count === 0;
  }

  read(bits: number): number {
    const value = this.peek(bits);
    this.skip(bits);
    return value;
  }

  peek(bits: number): number {
    while (this.count < bits && this.position < this.data.length) {
      this.buffer |= (this.data[this.position] ?? 0) << this.count;
      this.position += 1;
      this.count += 8;
    }
    return this.buffer & ((1 << bits) - 1);
  }

  skip(bits: number): void {
    if (bits > this.count) throw new BrokenDeflate();
    this.buffer >>>= bits;
    this.count -= bits;
  }

  takeBytes(length: number): Uint8Array {
    this.skip(this.count % 8);
    this.position -= this.count / 8;
    this.buffer = 0;
    this.count = 0;
    const bytes = this.data.subarray(this.position, this.position + length);
    this.position += bytes.length;
    return bytes;
  }
}

let fixed: BlockTables | undefined;

export function inflatePartial(
  data: Uint8Array,
  maxOutputBytes: number,
  work: (units: number) => void = () => {},
): PartialInflate {
  const output = new OutputBuffer('Flate', maxOutputBytes, data.length * 2);
  let flushed = false;
  const meter = new Meter(work);
  try {
    flushed = readBlocks(new BitReader(readZlibBody(data)), output, meter);
  } catch (error) {
    if (!(error instanceof BrokenDeflate)) throw error;
  }
  meter.report();
  return { output: output.finish(), flushed };
}

export function readZlibBody(data: Uint8Array): Uint8Array {
  const method = data[0] ?? 0;
  const flags = data[1] ?? 0;
  if (
    data.length < ZLIB_HEADER_BYTES ||
    (method & LENGTH_MASK) !== DEFLATE_METHOD ||
    method >> 4 > MAX_WINDOW_EXPONENT ||
    ((method << 8) | flags) % HEADER_CHECK !== 0 ||
    (flags & PRESET_DICTIONARY) !== 0
  ) {
    throw new BrokenDeflate();
  }
  return data.subarray(ZLIB_HEADER_BYTES);
}

function readBlocks(reader: BitReader, output: OutputBuffer, meter: Meter): boolean {
  let flushed = false;
  while (!reader.exhausted) {
    const final = reader.read(1) === 1;
    const tables = readBlockTables(reader, reader.read(2), meter);
    flushed = false;
    if (tables === undefined) flushed = readStoredBlock(reader, output) === 0;
    else readCompressedBlock(reader, output, tables, meter, Number.POSITIVE_INFINITY);
    meter.consume(reader.position, 1);
    if (final) return false;
  }
  return flushed;
}

export function readBlockTables(
  reader: BitReader,
  type: number,
  meter: Meter,
): BlockTables | undefined {
  if (type === STORED_BLOCK) return undefined;
  if (type === FIXED_BLOCK) {
    fixed ??= fixedTables();
    return fixed;
  }
  if (type === DYNAMIC_BLOCK) return readDynamicTables(reader, meter);
  throw new BrokenDeflate();
}

export function readStoredBlock(reader: BitReader, output: BlockOutput): number {
  const header = reader.takeBytes(4);
  const length = (header[0] ?? 0) | ((header[1] ?? 0) << 8);
  const complement = (header[2] ?? 0) | ((header[3] ?? 0) << 8);
  if (header.length < 4 || (length ^ 0xffff) !== complement) throw new BrokenDeflate();
  const bytes = reader.takeBytes(length);
  output.append(bytes);
  if (bytes.length < length) throw new BrokenDeflate();
  return length;
}

export function readCompressedBlock(
  reader: BitReader,
  output: BlockOutput,
  tables: BlockTables,
  meter: Meter,
  pauseAt: number,
): boolean {
  for (let symbols = 1; output.length < pauseAt; symbols += 1) {
    if (symbols % SYMBOLS_PER_METER === 0) meter.consume(reader.position);
    const symbol = decodeSymbol(reader, tables.literals);
    if (symbol === END_OF_BLOCK) return true;
    if (symbol < END_OF_BLOCK) {
      output.push(symbol);
      continue;
    }
    const lengthCode = symbol - FIRST_LENGTH_SYMBOL;
    const length = readExtended(reader, LENGTH_BASE, LENGTH_EXTRA, lengthCode);
    const distanceCode = decodeSymbol(reader, tables.distances);
    const distance = readExtended(reader, DISTANCE_BASE, DISTANCE_EXTRA, distanceCode);
    if (distance > output.length) throw new BrokenDeflate();
    output.repeatFrom(output.length - distance, length);
  }
  return false;
}

function readExtended(
  reader: BitReader,
  bases: readonly number[],
  extras: readonly number[],
  code: number,
): number {
  const base = bases[code];
  if (base === undefined) throw new BrokenDeflate();
  return base + reader.read(extras[code] ?? 0);
}

function decodeSymbol(reader: BitReader, table: HuffmanTable): number {
  const entry = table.entries[reader.peek(table.bits)] ?? 0;
  const length = entry & LENGTH_MASK;
  if (length === 0) throw new BrokenDeflate();
  reader.skip(length);
  return entry >>> SYMBOL_SHIFT;
}

function buildTable(lengths: ArrayLike<number>): HuffmanTable {
  const counts = new Uint16Array(MAX_CODE_BITS + 1);
  let bits = 1;
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const length = lengths[symbol] ?? 0;
    counts[length] = (counts[length] ?? 0) + 1;
    if (length > bits) bits = length;
  }
  const next = new Uint32Array(MAX_CODE_BITS + 1);
  let code = 0;
  for (let length = 1; length <= bits; length += 1) {
    code = (code + (length > 1 ? (counts[length - 1] ?? 0) : 0)) << 1;
    next[length] = code;
    if (code + (counts[length] ?? 0) > 1 << length) throw new BrokenDeflate();
  }
  const entries = new Uint16Array(1 << bits);
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const length = lengths[symbol] ?? 0;
    if (length === 0) continue;
    const assigned = next[length] ?? 0;
    next[length] = assigned + 1;
    const entry = (symbol << SYMBOL_SHIFT) | length;
    for (let index = reverseBits(assigned, length); index < entries.length; index += 1 << length) {
      entries[index] = entry;
    }
  }
  return { entries, bits };
}

function completeTable(
  lengths: Uint8Array,
  singleCodeAllowed: boolean,
  meter: Meter,
): HuffmanTable {
  let used = 0;
  let longest = 0;
  for (const length of lengths) {
    if (length === 0) continue;
    used += 1 << (MAX_CODE_BITS - length);
    if (length > longest) longest = length;
  }
  const tolerated = longest === 0 || (singleCodeAllowed && longest === 1);
  if (used < 1 << MAX_CODE_BITS && !tolerated) throw new BrokenDeflate();
  const table = buildTable(lengths);
  meter.add(table.entries.length);
  return table;
}

function reverseBits(value: number, length: number): number {
  let reversed = 0;
  for (let bit = 0; bit < length; bit += 1) {
    reversed = (reversed << 1) | ((value >>> bit) & 1);
  }
  return reversed;
}

function fixedTables(): BlockTables {
  const literals = new Uint8Array(LITERAL_CODES).fill(8);
  literals.fill(9, 144, 256);
  literals.fill(7, 256, 280);
  return {
    literals: buildTable(literals),
    distances: buildTable(new Uint8Array(FIXED_DISTANCE_CODES).fill(5)),
  };
}

function readDynamicTables(reader: BitReader, meter: Meter): BlockTables {
  const literalCount = reader.read(5) + FIRST_LENGTH_SYMBOL;
  const distanceCount = reader.read(5) + 1;
  const codeLengthCount = reader.read(4) + 4;
  if (literalCount > MAX_LITERAL_CODES || distanceCount > MAX_DISTANCE_CODES) {
    throw new BrokenDeflate();
  }
  const codeLengths = new Uint8Array(CODE_LENGTH_ORDER.length);
  for (let index = 0; index < codeLengthCount; index += 1) {
    codeLengths[CODE_LENGTH_ORDER[index] ?? 0] = reader.read(3);
  }
  const codeLengthTable = completeTable(codeLengths, false, meter);
  const lengths = readCodeLengths(reader, codeLengthTable, literalCount + distanceCount);
  if (lengths[END_OF_BLOCK] === 0) throw new BrokenDeflate();
  return {
    literals: completeTable(lengths.subarray(0, literalCount), true, meter),
    distances: completeTable(lengths.subarray(literalCount), true, meter),
  };
}

function readCodeLengths(reader: BitReader, table: HuffmanTable, total: number): Uint8Array {
  const lengths = new Uint8Array(total);
  let index = 0;
  while (index < total) {
    const symbol = decodeSymbol(reader, table);
    if (symbol < 16) {
      lengths[index] = symbol;
      index += 1;
      continue;
    }
    if (symbol === 16 && index === 0) throw new BrokenDeflate();
    const value = symbol === 16 ? (lengths[index - 1] ?? 0) : 0;
    const repeat = symbol === 18 ? reader.read(7) + 11 : reader.read(symbol === 16 ? 2 : 3) + 3;
    if (index + repeat > total) throw new BrokenDeflate();
    lengths.fill(value, index, index + repeat);
    index += repeat;
  }
  return lengths;
}
