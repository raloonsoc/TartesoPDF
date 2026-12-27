import { ImageError } from './image-error.ts';
import { type EntropyState, readEntropyBit } from './jpeg-entropy.ts';

export type HuffmanTable = {
  readonly counts: Uint8Array;
  readonly symbols: Uint8Array;
  readonly minCode: Int32Array;
  readonly maxCode: Int32Array;
  readonly valueIndex: Int32Array;
};

const TABLE_SIZE = 17;
const MAX_BITS = 16;
const MAX_SYMBOLS = 256;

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
  };
}

export function decodeHuffman(reader: EntropyState, table: HuffmanTable): number {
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
