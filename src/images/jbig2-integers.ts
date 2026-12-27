import type { ArithmeticDecoder } from './jbig2-arithmetic.ts';
import { ImageError } from './image-error.ts';

const CONTEXTS = 512;
const MAX_VALUE = 2 ** 31;

const RANGES: readonly (readonly [bits: number, low: number])[] = [
  [2, 0],
  [4, 4],
  [6, 20],
  [8, 84],
  [12, 340],
  [32, 4436],
];

export type IntegerContexts = Uint8Array;

export function createIntegerContexts(): IntegerContexts {
  return new Uint8Array(CONTEXTS);
}

export function decodeInteger(
  decoder: ArithmeticDecoder,
  contexts: IntegerContexts,
): number | undefined {
  let previous = 1;
  const next = (): number => {
    const bit = decoder.decode(contexts, previous);
    previous = previous < 256 ? (previous << 1) | bit : (((previous << 1) | bit) & 511) | 256;
    return bit;
  };
  const negative = next() === 1;
  let range = 0;
  while (range < RANGES.length - 1 && next() === 1) range += 1;
  const [bits, low] = RANGES[range] ?? [0, 0];
  let value = 0;
  for (let index = 0; index < bits; index++) value = value * 2 + next();
  value += low;
  if (value > MAX_VALUE) throw new ImageError('Entero aritmético fuera de rango');
  if (!negative) return value;
  return value === 0 ? undefined : -value;
}

export function decodeSymbolId(
  decoder: ArithmeticDecoder,
  contexts: Uint8Array,
  length: number,
): number {
  let previous = 1;
  for (let index = 0; index < length; index++) {
    previous = (previous << 1) | decoder.decode(contexts, previous);
  }
  return previous - (1 << length);
}
