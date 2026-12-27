const QE: readonly (readonly [number, number, number, number])[] = [
  [0x5601, 1, 1, 1],
  [0x3401, 2, 6, 0],
  [0x1801, 3, 9, 0],
  [0x0ac1, 4, 12, 0],
  [0x0521, 5, 29, 0],
  [0x0221, 38, 33, 0],
  [0x5601, 7, 6, 1],
  [0x5401, 8, 14, 0],
  [0x4801, 9, 14, 0],
  [0x3801, 10, 14, 0],
  [0x3001, 11, 17, 0],
  [0x2401, 12, 18, 0],
  [0x1c01, 13, 20, 0],
  [0x1601, 29, 21, 0],
  [0x5601, 15, 14, 1],
  [0x5401, 16, 14, 0],
  [0x5101, 17, 15, 0],
  [0x4801, 18, 16, 0],
  [0x3801, 19, 17, 0],
  [0x3401, 20, 18, 0],
  [0x3001, 21, 19, 0],
  [0x2801, 22, 19, 0],
  [0x2401, 23, 20, 0],
  [0x2201, 24, 21, 0],
  [0x1c01, 25, 22, 0],
  [0x1801, 26, 23, 0],
  [0x1601, 27, 24, 0],
  [0x1401, 28, 25, 0],
  [0x1201, 29, 26, 0],
  [0x1101, 30, 27, 0],
  [0x0ac1, 31, 28, 0],
  [0x09c1, 32, 29, 0],
  [0x08a1, 33, 30, 0],
  [0x0521, 34, 31, 0],
  [0x0441, 35, 32, 0],
  [0x02a1, 36, 33, 0],
  [0x0221, 37, 34, 0],
  [0x0141, 38, 35, 0],
  [0x0111, 39, 36, 0],
  [0x0085, 40, 37, 0],
  [0x0049, 41, 38, 0],
  [0x0025, 42, 39, 0],
  [0x0015, 43, 40, 0],
  [0x0009, 44, 41, 0],
  [0x0005, 45, 42, 0],
  [0x0001, 45, 43, 0],
  [0x5601, 46, 46, 0],
];

export type Contexts = Map<string | number, { index: number; mps: number }>;

export class ArithmeticEncoder {
  private readonly output: number[] = [0];
  private a = 0x8000;
  private c = 0;
  private ct = 12;

  encode(contexts: Contexts, key: string | number, bit: number): void {
    let state = contexts.get(key);
    if (state === undefined) {
      state = { index: 0, mps: 0 };
      contexts.set(key, state);
    }
    const [qe, nextMps, nextLps, swap] = QE[state.index] ?? [0, 0, 0, 0];
    this.a -= qe;
    if (bit === state.mps) {
      if ((this.a & 0x8000) !== 0) {
        this.c += qe;
        return;
      }
      if (this.a < qe) this.a = qe;
      else this.c += qe;
      state.index = nextMps;
    } else {
      if (this.a < qe) this.c += qe;
      else this.a = qe;
      if (swap === 1) state.mps = 1 - state.mps;
      state.index = nextLps;
    }
    do {
      this.a *= 2;
      this.c *= 2;
      this.ct -= 1;
      if (this.ct === 0) this.byteOut();
    } while ((this.a & 0x8000) === 0);
  }

  finish(): Uint8Array {
    const limit = this.c + this.a;
    this.c = this.c - (this.c % 0x10000) + 0xffff;
    if (this.c >= limit) this.c -= 0x8000;
    this.c *= 2 ** this.ct;
    this.byteOut();
    this.c *= 2 ** this.ct;
    this.byteOut();
    const bytes = this.output.slice(1);
    if (bytes.at(-1) === 0xff) bytes.pop();
    return Uint8Array.of(...bytes, 0xff, 0xac);
  }

  private byteOut(): void {
    const last = this.output.length - 1;
    if (this.output[last] === 0xff) {
      this.stuff();
      return;
    }
    if (this.c >= 0x8000000) {
      this.output[last] = (this.output[last] ?? 0) + 1;
      if (this.output[last] === 0xff) {
        this.c %= 0x8000000;
        this.stuff();
        return;
      }
    }
    this.output.push(Math.floor(this.c / 0x80000) & 0xff);
    this.c %= 0x80000;
    this.ct = 8;
  }

  private stuff(): void {
    this.output.push(Math.floor(this.c / 0x100000) & 0xff);
    this.c %= 0x100000;
    this.ct = 7;
  }
}

const INTEGER_RANGES: readonly (readonly [number, string, number])[] = [
  [0, '0', 2],
  [4, '10', 4],
  [20, '110', 6],
  [84, '1110', 8],
  [340, '11110', 12],
  [4436, '11111', 32],
];

export function encodeInteger(
  encoder: ArithmeticEncoder,
  contexts: Contexts,
  procedure: string,
  value: number | 'oob',
): void {
  let previous = 1;
  const put = (bit: number): void => {
    encoder.encode(contexts, `${procedure}${previous}`, bit);
    previous = previous < 256 ? (previous << 1) | bit : (((previous << 1) | bit) & 511) | 256;
  };
  const sign = value === 'oob' || value < 0 ? 1 : 0;
  const magnitude = value === 'oob' ? 0 : Math.abs(value);
  put(sign);
  const range = INTEGER_RANGES.findLast(([low]) => magnitude >= low) ?? [0, '0', 2];
  const [low, prefix, bits] = range;
  for (const digit of prefix) put(Number(digit));
  for (let bit = bits - 1; bit >= 0; bit--) put(Math.floor((magnitude - low) / 2 ** bit) % 2);
}

export function encodeSymbolId(
  encoder: ArithmeticEncoder,
  contexts: Contexts,
  length: number,
  value: number,
): void {
  let previous = 1;
  for (let bit = length - 1; bit >= 0; bit--) {
    const digit = (value >> bit) & 1;
    encoder.encode(contexts, `ID${previous}`, digit);
    previous = (previous << 1) | digit;
  }
}

export class BitWriter {
  private readonly bits: number[] = [];

  code(text: string): void {
    for (const digit of text) if (digit !== ' ') this.bits.push(Number(digit));
  }

  number(value: number, length: number): void {
    for (let bit = length - 1; bit >= 0; bit--) this.bits.push(Math.floor(value / 2 ** bit) % 2);
  }

  align(): void {
    while (this.bits.length % 8 !== 0) this.bits.push(0);
  }

  bytes(data: Uint8Array): void {
    this.align();
    for (const byte of data) this.number(byte, 8);
  }

  finish(): Uint8Array {
    this.align();
    const output = new Uint8Array(this.bits.length / 8);
    for (const [index, bit] of this.bits.entries()) {
      output[index >> 3] = (output[index >> 3] ?? 0) | (bit << (7 - (index & 7)));
    }
    return output;
  }
}

const WHITE_SHORT = ['00110101', '000111', '0111', '1000'];
const BLACK_SHORT = ['0000110111', '010', '11', '10'];
export const END_OF_BLOCK = '000000000001000000000001';

export function encodeMmr(rows: readonly (readonly number[])[], endOfBlock = true): Uint8Array {
  const writer = new BitWriter();
  for (const row of rows) {
    let x = 0;
    const run = (color: number): number => {
      let length = 0;
      while (length < 3 && x < row.length && row[x] === color) {
        length += 1;
        x += 1;
      }
      return length;
    };
    while (x < row.length) {
      const white = run(0);
      const black = run(1);
      writer.code(`001${WHITE_SHORT[white]}${BLACK_SHORT[black]}`);
    }
  }
  if (endOfBlock) writer.code(END_OF_BLOCK);
  return writer.finish();
}
