import { filterDamage } from './filter-error.ts';
import { OutputBuffer } from './output-buffer.ts';

const CLEAR_TABLE = 256;
const END_OF_DATA = 257;
const FIRST_FREE_CODE = 258;
const TABLE_SIZE = 4096;
const MIN_CODE_BITS = 9;
const MAX_CODE_BITS = 12;

export type EarlyChange = 0 | 1;

type LzwResult = {
  readonly output: Uint8Array;
  readonly end: number | undefined;
};

export function decodeLzw(
  data: Uint8Array,
  maxOutputBytes: number,
  earlyChange: EarlyChange,
): Uint8Array {
  return readLzw(data, maxOutputBytes, earlyChange).output;
}

export function lzwEnd(
  data: Uint8Array,
  maxOutputBytes: number,
  earlyChange: EarlyChange,
): number | undefined {
  return readLzw(data, maxOutputBytes, earlyChange).end;
}

function readLzw(data: Uint8Array, maxOutputBytes: number, earlyChange: EarlyChange): LzwResult {
  const output = new OutputBuffer('LZW', maxOutputBytes, data.length * 2);
  const starts = new Uint32Array(TABLE_SIZE);
  const lengths = new Uint32Array(TABLE_SIZE);
  let nextCode = FIRST_FREE_CODE;
  let codeBits = MIN_CODE_BITS;
  let previousStart = 0;
  let previousLength = 0;
  let buffer = 0;
  let bufferedBits = 0;
  let position = 0;

  for (;;) {
    while (bufferedBits < codeBits && position < data.length) {
      buffer = ((buffer << 8) | (data[position] ?? 0)) & 0xfffff;
      bufferedBits += 8;
      position += 1;
    }
    if (bufferedBits < codeBits) return { output: output.finish(), end: undefined };
    bufferedBits -= codeBits;
    const code = (buffer >> bufferedBits) & ((1 << codeBits) - 1);

    if (code === END_OF_DATA) return { output: output.finish(), end: position };
    if (code === CLEAR_TABLE) {
      nextCode = FIRST_FREE_CODE;
      codeBits = MIN_CODE_BITS;
      previousLength = 0;
      continue;
    }

    const start = output.length;
    if (code < CLEAR_TABLE) {
      output.push(code);
    } else if (code < nextCode) {
      output.repeatFrom(starts[code] ?? 0, lengths[code] ?? 0);
    } else if (code === nextCode && previousLength > 0) {
      output.repeatFrom(previousStart, previousLength + 1);
    } else {
      throw filterDamage(`El código LZW ${code} no está en la tabla`, output.finish());
    }

    if (previousLength > 0 && nextCode < TABLE_SIZE) {
      starts[nextCode] = previousStart;
      lengths[nextCode] = previousLength + 1;
      nextCode += 1;
      if (codeBits < MAX_CODE_BITS && nextCode + earlyChange >= 1 << codeBits) codeBits += 1;
    }
    previousStart = start;
    previousLength = output.length - start;
  }
}
