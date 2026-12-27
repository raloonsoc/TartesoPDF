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

type BlockTables = {
  readonly literals: HuffmanTable;
  readonly distances: HuffmanTable;
};

class BrokenDeflate extends Error {
  override readonly name = 'BrokenDeflate';
}

class BitReader {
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

export function inflatePartial(data: Uint8Array, maxOutputBytes: number): PartialInflate {
  const output = new OutputBuffer('Flate', maxOutputBytes, data.length * 2);
  let flushed = false;
  try {
    flushed = readBlocks(new BitReader(readZlibBody(data)), output);
  } catch (error) {
    if (!(error instanceof BrokenDeflate)) throw error;
  }
  return { output: output.finish(), flushed };
}

function readZlibBody(data: Uint8Array): Uint8Array {
  const method = data[0] ?? 0;
  const flags = data[1] ?? 0;
  if (
    data.length < ZLIB_HEADER_BYTES ||
    (method & LENGTH_MASK) !== DEFLATE_METHOD ||
    ((method << 8) | flags) % HEADER_CHECK !== 0 ||
    (flags & PRESET_DICTIONARY) !== 0
  ) {
    throw new BrokenDeflate();
  }
  return data.subarray(ZLIB_HEADER_BYTES);
}

function readBlocks(reader: BitReader, output: OutputBuffer): boolean {
  let flushed = false;
  while (!reader.exhausted) {
    const final = reader.read(1) === 1;
    const type = reader.read(2);
    flushed = false;
    if (type === STORED_BLOCK) {
      flushed = readStoredBlock(reader, output) === 0;
    } else if (type === FIXED_BLOCK) {
      readCompressedBlock(reader, output, fixedTables());
    } else if (type === DYNAMIC_BLOCK) {
      readCompressedBlock(reader, output, readDynamicTables(reader));
    } else {
      throw new BrokenDeflate();
    }
    if (final) return false;
  }
  return flushed;
}

function readStoredBlock(reader: BitReader, output: OutputBuffer): number {
  const header = reader.takeBytes(4);
  const length = (header[0] ?? 0) | ((header[1] ?? 0) << 8);
  const complement = (header[2] ?? 0) | ((header[3] ?? 0) << 8);
  if (header.length < 4 || (length ^ 0xffff) !== complement) throw new BrokenDeflate();
  const bytes = reader.takeBytes(length);
  output.append(bytes);
  if (bytes.length < length) throw new BrokenDeflate();
  return length;
}

function readCompressedBlock(reader: BitReader, output: OutputBuffer, tables: BlockTables): void {
  for (;;) {
    const symbol = decodeSymbol(reader, tables.literals);
    if (symbol === END_OF_BLOCK) return;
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

function readDynamicTables(reader: BitReader): BlockTables {
  const literalCount = reader.read(5) + FIRST_LENGTH_SYMBOL;
  const distanceCount = reader.read(5) + 1;
  const codeLengthCount = reader.read(4) + 4;
  const codeLengths = new Uint8Array(CODE_LENGTH_ORDER.length);
  for (let index = 0; index < codeLengthCount; index += 1) {
    codeLengths[CODE_LENGTH_ORDER[index] ?? 0] = reader.read(3);
  }
  const lengths = readCodeLengths(reader, buildTable(codeLengths), literalCount + distanceCount);
  return {
    literals: buildTable(lengths.subarray(0, literalCount)),
    distances: buildTable(lengths.subarray(literalCount)),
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
