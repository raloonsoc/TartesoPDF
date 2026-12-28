import { ImageError } from './image-error.ts';
import { type EntropyState, fillEntropy, readEntropyBit } from './jpeg-entropy.ts';

export type HuffmanTable = {
  readonly counts: Uint8Array;
  readonly symbols: Uint8Array;
  readonly minCode: Int32Array;
  readonly maxCode: Int32Array;
  readonly valueIndex: Int32Array;
  readonly lookup: Uint16Array;
};

const TABLE_SIZE = 17;
const MAX_BITS = 16;
const MAX_SYMBOLS = 256;
const LOOKUP_BITS = 9;
const LOOKUP_SIZE = 1 << LOOKUP_BITS;

export function buildHuffmanTable(counts: Uint8Array, symbols: Uint8Array): HuffmanTable {
  const minCode = new Int32Array(TABLE_SIZE).fill(-1);
  const maxCode = new Int32Array(TABLE_SIZE).fill(-1);
  const valueIndex = new Int32Array(TABLE_SIZE);
  let code = 0;
  let symbolIndex = 0;
  for (let length = 1; length <= MAX_BITS; length++) {
    const count = counts[length] ?? 0;
    if (count === 0) {
      code <<= 1;
      continue;
    }
    minCode[length] = code;
    valueIndex[length] = symbolIndex;
    code += count;
    maxCode[length] = code - 1;
    if (code > 1 << length) {
      throw new ImageError('Tabla Huffman de JPEG sobreasignada');
    }
    symbolIndex += count;
    code <<= 1;
  }
  if (symbolIndex > MAX_SYMBOLS) throw new ImageError('Tabla Huffman de JPEG demasiado grande');
  return {
    counts: counts.slice(),
    symbols: symbols.slice(),
    minCode,
    maxCode,
    valueIndex,
    lookup: buildLookup(counts, symbols),
  };
}

function buildLookup(counts: Uint8Array, symbols: Uint8Array): Uint16Array {
  const lookup = new Uint16Array(LOOKUP_SIZE);
  let code = 0;
  let symbolIndex = 0;
  for (let length = 1; length <= LOOKUP_BITS; length++) {
    const span = 1 << (LOOKUP_BITS - length);
    for (let index = 0; index < (counts[length] ?? 0); index++) {
      const symbol = symbols[symbolIndex];
      if (symbol !== undefined) {
        lookup.fill((length << 8) | symbol, code * span, (code + 1) * span);
      }
      code += 1;
      symbolIndex += 1;
    }
    code <<= 1;
  }
  return lookup;
}

export function decodeHuffman(reader: EntropyState, table: HuffmanTable): number {
  if (reader.bitCount < LOOKUP_BITS) fillEntropy(reader);
  const { bitBuffer, bitCount } = reader;
  const window =
    bitCount >= LOOKUP_BITS
      ? bitBuffer >>> (bitCount - LOOKUP_BITS)
      : bitBuffer << (LOOKUP_BITS - bitCount);
  const entry = table.lookup[window & (LOOKUP_SIZE - 1)] ?? 0;
  const length = entry >> 8;
  if (length === 0 || length > bitCount) return decodeHuffmanByBit(reader, table);
  reader.bitCount = bitCount - length;
  return entry & 0xff;
}

function decodeHuffmanByBit(reader: EntropyState, table: HuffmanTable): number {
  let code = 0;
  for (let length = 1; length <= MAX_BITS; length++) {
    code = (code << 1) | readEntropyBit(reader);
    const maximum = table.maxCode[length] ?? -1;
    if (maximum < 0 || code > maximum) continue;
    const index = (table.valueIndex[length] ?? 0) + code - (table.minCode[length] ?? 0);
    const symbol = table.symbols[index];
    if (symbol === undefined) throw new ImageError('Código Huffman fuera de la tabla');
    return symbol;
  }
  throw new ImageError('Código Huffman inválido en el stream JPEG');
}
