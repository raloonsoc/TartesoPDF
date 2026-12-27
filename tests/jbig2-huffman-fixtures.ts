import type { BitWriter } from './jbig2-coders.ts';

type Line = readonly [prefix: string, rangeBits: number, low: number, kind?: 'below'];

export type HuffmanCodes = { readonly lines: readonly Line[]; readonly outOfBand?: string };

function parse(text: string, outOfBand?: string): HuffmanCodes {
  const lines = text
    .trim()
    .split('\n')
    .map((line): Line => {
      const [prefix = '', bits = '0', low = '0', kind] = line.trim().split(' ');
      const entry = [prefix, Number(bits), Number(low)] as const;
      return kind === 'below' ? [...entry, 'below'] : entry;
    });
  return outOfBand === undefined ? { lines } : { lines, outOfBand };
}

export const STANDARD_CODES: readonly HuffmanCodes[] = [
  parse(`0 4 0
    10 8 16
    110 16 272
    111 32 65808`),
  parse(
    `0 0 0
    10 0 1
    110 0 2
    1110 3 3
    11110 6 11
    111110 32 75`,
    '111111',
  ),
  parse(
    `11111110 8 -256
    0 0 0
    10 0 1
    110 0 2
    1110 3 3
    11110 6 11
    11111111 32 -257 below
    1111110 32 75`,
    '111110',
  ),
  parse(`0 0 1
    10 0 2
    110 0 3
    1110 3 4
    11110 6 12
    11111 32 76`),
  parse(`1111110 8 -255
    0 0 1
    10 0 2
    110 0 3
    1110 3 4
    11110 6 12
    1111111 32 -256 below
    111110 32 76`),
  parse(`11100 10 -2048
    1000 9 -1024
    1001 8 -512
    1010 7 -256
    11101 6 -128
    11110 5 -64
    1011 5 -32
    00 7 0
    010 7 128
    011 8 256
    1100 9 512
    1101 10 1024
    111110 32 -2049 below
    111111 32 2048`),
  parse(`1000 9 -1024
    000 8 -512
    1001 7 -256
    11010 6 -128
    11011 5 -64
    1010 5 -32
    1011 5 0
    11100 5 32
    11101 6 64
    1100 7 128
    001 8 256
    010 9 512
    011 10 1024
    11110 32 -1025 below
    11111 32 2048`),
  parse(
    `11111100 3 -15
    111111100 1 -7
    11111101 1 -5
    111111101 0 -3
    1111100 0 -2
    1010 0 -1
    00 1 0
    11010 0 2
    111010 0 3
    100 4 4
    111011 1 20
    1011 4 22
    1100 5 38
    11011 6 70
    11100 7 134
    111100 7 262
    1111101 8 390
    111101 10 646
    111111110 32 -16 below
    111111111 32 1670`,
    '01',
  ),
  parse(
    `11111100 4 -31
    111111100 2 -15
    11111101 2 -11
    111111101 1 -7
    1111100 1 -5
    1010 1 -3
    010 1 -1
    011 1 1
    11010 1 3
    111010 1 5
    100 5 7
    111011 2 39
    1011 5 43
    1100 6 75
    11011 7 139
    11100 8 267
    111100 8 523
    1111101 9 779
    111101 11 1291
    111111110 32 -32 below
    111111111 32 3339`,
    '00',
  ),
  parse(
    `1111010 4 -21
    11111100 0 -5
    1111011 0 -4
    11000 0 -3
    00 2 -2
    11001 0 2
    110110 0 3
    1111100 0 4
    11111101 0 5
    01 6 6
    11010 5 70
    110111 5 102
    111000 6 134
    111001 7 198
    111010 8 326
    111011 9 582
    111100 10 1094
    1111101 11 2118
    11111110 32 -22 below
    11111111 32 4166`,
    '10',
  ),
  parse(`0 0 1
    10 1 2
    1100 0 4
    1101 1 5
    11100 1 7
    11101 2 9
    111100 2 13
    1111010 2 17
    1111011 3 21
    1111100 4 29
    1111101 5 45
    1111110 6 77
    1111111 32 141`),
  parse(`0 0 1
    10 0 2
    110 1 3
    11100 0 5
    11101 1 6
    111100 1 8
    1111010 0 10
    1111011 1 11
    1111100 2 13
    1111101 3 17
    1111110 4 25
    11111110 5 41
    11111111 32 73`),
  parse(`0 0 1
    100 0 2
    1100 0 3
    11100 0 4
    1101 1 5
    101 3 7
    111010 1 15
    111011 2 17
    111100 3 21
    111101 4 29
    111110 5 45
    1111110 6 77
    1111111 32 141`),
  parse(`100 0 -2
    101 0 -1
    0 0 0
    110 0 1
    111 0 2`),
  parse(`1111100 4 -24
    111100 2 -8
    11100 1 -4
    1100 0 -2
    100 0 -1
    0 0 0
    101 0 1
    1101 0 2
    11101 1 3
    111101 2 5
    1111101 4 9
    1111110 32 -25 below
    1111111 32 25`),
];

export const standard = (name: number): HuffmanCodes => STANDARD_CODES[name - 1] ?? { lines: [] };

export function writeHuffman(writer: BitWriter, table: HuffmanCodes, value: number | 'oob'): void {
  if (value === 'oob') {
    writer.code(table.outOfBand ?? '');
    return;
  }
  for (const [prefix, bits, low, kind] of table.lines) {
    const offset = kind === 'below' ? low - value : value - low;
    if (offset < 0 || offset >= 2 ** bits) continue;
    writer.code(prefix);
    writer.number(offset, bits);
    return;
  }
  throw new Error(`La tabla no codifica ${value}`);
}
