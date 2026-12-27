import { type BitReader, bitsLeft, readBit, readBits } from './bit-reader.ts';
import { ImageError } from './image-error.ts';
import { MAX_HUFFMAN_LINES } from './image-limits.ts';
import {
  type Budget,
  HUFFMAN_LINE_BYTES,
  HUFFMAN_LINE_WORK,
  spendMemory,
  spendWork,
} from './jbig2-budget.ts';

type LineKind = 'range' | 'below' | 'out-of-band';

export type HuffmanLine = {
  readonly prefixLength: number;
  readonly rangeLength: number;
  readonly low: number;
  readonly kind: LineKind;
};

export type HuffmanTable = {
  readonly lines: readonly HuffmanLine[];
  readonly counts: Int32Array;
};

const MAX_PREFIX_LENGTH = 32;
const OPEN_RANGE_BITS = 32;

export function buildHuffmanTable(lines: readonly HuffmanLine[]): HuffmanTable {
  const used = lines.filter((line) => line.prefixLength > 0);
  const counts = new Int32Array(MAX_PREFIX_LENGTH + 1);
  for (const line of used) {
    if (line.prefixLength > MAX_PREFIX_LENGTH) {
      throw new ImageError('JBIG2: código de Huffman demasiado largo');
    }
    counts[line.prefixLength] = (counts[line.prefixLength] ?? 0) + 1;
  }
  return { lines: used.toSorted((a, b) => a.prefixLength - b.prefixLength), counts };
}

export function readHuffman(reader: BitReader, table: HuffmanTable): number | undefined {
  let code = 0;
  let first = 0;
  let start = 0;
  for (let length = 1; length <= MAX_PREFIX_LENGTH; length++) {
    checkData(reader);
    code = code * 2 + readBit(reader);
    const count = table.counts[length] ?? 0;
    if (code - first < count) return readValue(reader, table.lines[start + code - first]);
    start += count;
    first = (first + count) * 2;
  }
  throw new ImageError('JBIG2: código de Huffman desconocido');
}

export function requireHuffman(reader: BitReader, table: HuffmanTable): number {
  const value = readHuffman(reader, table);
  if (value === undefined) throw new ImageError('JBIG2: valor fuera de banda inesperado');
  return value;
}

export function checkData(reader: BitReader): void {
  if (bitsLeft(reader) <= 0) throw new ImageError('JBIG2: datos truncados');
}

function readValue(reader: BitReader, line: HuffmanLine | undefined): number | undefined {
  if (line === undefined) throw new ImageError('JBIG2: código de Huffman desconocido');
  if (line.kind === 'out-of-band') return undefined;
  const offset = readBits(reader, line.rangeLength);
  return line.kind === 'below' ? line.low - offset : line.low + offset;
}

export function readHuffmanTableSegment(data: Uint8Array, budget: Budget): HuffmanTable {
  if (data.length < 9) throw new ImageError('JBIG2: tabla de Huffman truncada');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const flags = view.getUint8(0);
  const prefixBits = ((flags >> 1) & 7) + 1;
  const rangeBits = ((flags >> 4) & 7) + 1;
  const low = view.getInt32(1);
  const high = view.getInt32(5);
  const reader = { data: data.subarray(9), position: 0 };
  const lines: HuffmanLine[] = [];
  const read = (bits: number): number => {
    checkData(reader);
    return readBits(reader, bits);
  };
  const reserveLine = (): void => {
    spendMemory(budget, HUFFMAN_LINE_BYTES);
    spendWork(budget, HUFFMAN_LINE_WORK);
  };
  let current = low;
  while (current < high) {
    if (lines.length >= MAX_HUFFMAN_LINES) throw new ImageError('JBIG2: tabla demasiado grande');
    reserveLine();
    const prefixLength = read(prefixBits);
    const rangeLength = read(rangeBits);
    if (rangeLength > OPEN_RANGE_BITS) throw new ImageError('JBIG2: rango de Huffman no válido');
    lines.push({ prefixLength, rangeLength, low: current, kind: 'range' });
    current += 2 ** rangeLength;
  }
  reserveLine();
  lines.push({
    prefixLength: read(prefixBits),
    rangeLength: OPEN_RANGE_BITS,
    low: low - 1,
    kind: 'below',
  });
  reserveLine();
  lines.push({
    prefixLength: read(prefixBits),
    rangeLength: OPEN_RANGE_BITS,
    low: high,
    kind: 'range',
  });
  if ((flags & 1) === 1) {
    reserveLine();
    lines.push({ prefixLength: read(prefixBits), rangeLength: 0, low: 0, kind: 'out-of-band' });
  }
  return buildHuffmanTable(lines);
}

type StandardDefinition = {
  readonly lines: readonly (readonly [number, number, number])[];
  readonly below?: readonly [prefixLength: number, low: number];
  readonly above?: readonly [prefixLength: number, low: number];
  readonly outOfBand?: number;
};

const STANDARD: readonly StandardDefinition[] = [
  {
    lines: [
      [1, 4, 0],
      [2, 8, 16],
      [3, 16, 272],
    ],
    above: [3, 65808],
  },
  {
    lines: [
      [1, 0, 0],
      [2, 0, 1],
      [3, 0, 2],
      [4, 3, 3],
      [5, 6, 11],
    ],
    above: [6, 75],
    outOfBand: 6,
  },
  {
    lines: [
      [8, 8, -256],
      [1, 0, 0],
      [2, 0, 1],
      [3, 0, 2],
      [4, 3, 3],
      [5, 6, 11],
    ],
    below: [8, -257],
    above: [7, 75],
    outOfBand: 6,
  },
  {
    lines: [
      [1, 0, 1],
      [2, 0, 2],
      [3, 0, 3],
      [4, 3, 4],
      [5, 6, 12],
    ],
    above: [5, 76],
  },
  {
    lines: [
      [7, 8, -255],
      [1, 0, 1],
      [2, 0, 2],
      [3, 0, 3],
      [4, 3, 4],
      [5, 6, 12],
    ],
    below: [7, -256],
    above: [6, 76],
  },
  {
    lines: [
      [5, 10, -2048],
      [4, 9, -1024],
      [4, 8, -512],
      [4, 7, -256],
      [5, 6, -128],
      [5, 5, -64],
      [4, 5, -32],
      [2, 7, 0],
      [3, 7, 128],
      [3, 8, 256],
      [4, 9, 512],
      [4, 10, 1024],
    ],
    below: [6, -2049],
    above: [6, 2048],
  },
  {
    lines: [
      [4, 9, -1024],
      [3, 8, -512],
      [4, 7, -256],
      [5, 6, -128],
      [5, 5, -64],
      [4, 5, -32],
      [4, 5, 0],
      [5, 5, 32],
      [5, 6, 64],
      [4, 7, 128],
      [3, 8, 256],
      [3, 9, 512],
      [3, 10, 1024],
    ],
    below: [5, -1025],
    above: [5, 2048],
  },
  {
    lines: [
      [8, 3, -15],
      [9, 1, -7],
      [8, 1, -5],
      [9, 0, -3],
      [7, 0, -2],
      [4, 0, -1],
      [2, 1, 0],
      [5, 0, 2],
      [6, 0, 3],
      [3, 4, 4],
      [6, 1, 20],
      [4, 4, 22],
      [4, 5, 38],
      [5, 6, 70],
      [5, 7, 134],
      [6, 7, 262],
      [7, 8, 390],
      [6, 10, 646],
    ],
    below: [9, -16],
    above: [9, 1670],
    outOfBand: 2,
  },
  {
    lines: [
      [8, 4, -31],
      [9, 2, -15],
      [8, 2, -11],
      [9, 1, -7],
      [7, 1, -5],
      [4, 1, -3],
      [3, 1, -1],
      [3, 1, 1],
      [5, 1, 3],
      [6, 1, 5],
      [3, 5, 7],
      [6, 2, 39],
      [4, 5, 43],
      [4, 6, 75],
      [5, 7, 139],
      [5, 8, 267],
      [6, 8, 523],
      [7, 9, 779],
      [6, 11, 1291],
    ],
    below: [9, -32],
    above: [9, 3339],
    outOfBand: 2,
  },
  {
    lines: [
      [7, 4, -21],
      [8, 0, -5],
      [7, 0, -4],
      [5, 0, -3],
      [2, 2, -2],
      [5, 0, 2],
      [6, 0, 3],
      [7, 0, 4],
      [8, 0, 5],
      [2, 6, 6],
      [5, 5, 70],
      [6, 5, 102],
      [6, 6, 134],
      [6, 7, 198],
      [6, 8, 326],
      [6, 9, 582],
      [6, 10, 1094],
      [7, 11, 2118],
    ],
    below: [8, -22],
    above: [8, 4166],
    outOfBand: 2,
  },
  {
    lines: [
      [1, 0, 1],
      [2, 1, 2],
      [4, 0, 4],
      [4, 1, 5],
      [5, 1, 7],
      [5, 2, 9],
      [6, 2, 13],
      [7, 2, 17],
      [7, 3, 21],
      [7, 4, 29],
      [7, 5, 45],
      [7, 6, 77],
    ],
    above: [7, 141],
  },
  {
    lines: [
      [1, 0, 1],
      [2, 0, 2],
      [3, 1, 3],
      [5, 0, 5],
      [5, 1, 6],
      [6, 1, 8],
      [7, 0, 10],
      [7, 1, 11],
      [7, 2, 13],
      [7, 3, 17],
      [7, 4, 25],
      [8, 5, 41],
    ],
    above: [8, 73],
  },
  {
    lines: [
      [1, 0, 1],
      [3, 0, 2],
      [4, 0, 3],
      [5, 0, 4],
      [4, 1, 5],
      [3, 3, 7],
      [6, 1, 15],
      [6, 2, 17],
      [6, 3, 21],
      [6, 4, 29],
      [6, 5, 45],
      [7, 6, 77],
    ],
    above: [7, 141],
  },
  {
    lines: [
      [3, 0, -2],
      [3, 0, -1],
      [1, 0, 0],
      [3, 0, 1],
      [3, 0, 2],
    ],
  },
  {
    lines: [
      [7, 4, -24],
      [6, 2, -8],
      [5, 1, -4],
      [4, 0, -2],
      [3, 0, -1],
      [1, 0, 0],
      [3, 0, 1],
      [4, 0, 2],
      [5, 1, 3],
      [6, 2, 5],
      [7, 4, 9],
    ],
    below: [7, -25],
    above: [7, 25],
  },
];

const standardTables = new Map<number, HuffmanTable>();

export function standardTable(name: number): HuffmanTable {
  const cached = standardTables.get(name);
  if (cached !== undefined) return cached;
  const definition = STANDARD[name - 1];
  if (definition === undefined) throw new ImageError(`JBIG2: no existe la tabla B.${name}`);
  const lines: HuffmanLine[] = definition.lines.map(([prefixLength, rangeLength, low]) => ({
    prefixLength,
    rangeLength,
    low,
    kind: 'range',
  }));
  const open = OPEN_RANGE_BITS;
  if (definition.below !== undefined) {
    const [prefixLength, low] = definition.below;
    lines.push({ prefixLength, rangeLength: open, low, kind: 'below' });
  }
  if (definition.above !== undefined) {
    const [prefixLength, low] = definition.above;
    lines.push({ prefixLength, rangeLength: open, low, kind: 'range' });
  }
  if (definition.outOfBand !== undefined) {
    const prefixLength = definition.outOfBand;
    lines.push({ prefixLength, rangeLength: 0, low: 0, kind: 'out-of-band' });
  }
  const table = buildHuffmanTable(lines);
  standardTables.set(name, table);
  return table;
}
