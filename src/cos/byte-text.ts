const EXACT_DECIMAL_DIGITS = 15;
const DECIMAL_RADIX = 10;
const DIGIT_ZERO = 0x30;
const PLUS = 0x2b;
const MINUS = 0x2d;

const sliceText: (this: Uint8Array, encoding: 'latin1', start: number, end: number) => string =
  Buffer.prototype.toString;

export function latin1(bytes: Uint8Array, start: number, end: number): string {
  return sliceText.call(bytes, 'latin1', start, end);
}

export function readShortInteger(
  bytes: Uint8Array,
  start: number,
  end: number,
): number | undefined {
  const sign = bytes[start];
  let offset = sign === PLUS || sign === MINUS ? start + 1 : start;
  if (offset >= end || end - offset > EXACT_DECIMAL_DIGITS) return undefined;
  let value = 0;
  for (; offset < end; offset += 1) {
    const digit = (bytes[offset] ?? 0) - DIGIT_ZERO;
    if (digit < 0 || digit >= DECIMAL_RADIX) return undefined;
    value = value * DECIMAL_RADIX + digit;
  }
  return sign === MINUS ? -value : value;
}
