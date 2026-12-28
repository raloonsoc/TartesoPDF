import { expect, test } from 'bun:test';
import { decodeAscii85 } from '../src/filters/ascii85.ts';
import { decodeAsciiHex } from '../src/filters/ascii-hex.ts';
import { FilterDamageError, FilterError } from '../src/filters/filter-error.ts';
import type { ByteSource } from '../src/filters/predictor-rows.ts';
import { createAscii85Chunks, createAsciiHexChunks } from '../src/filters/text-chunks.ts';

const encoder = new TextEncoder();
const LIMIT = 1 << 20;

function source(data: Uint8Array, step: number): ByteSource & { consumed(): number } {
  let position = 0;
  return {
    consumed: () => position,
    read(target) {
      const part = data.subarray(position, position + Math.min(step, target.length));
      target.set(part);
      position += part.length;
      return part.length;
    },
  };
}

function drain(chunks: ByteSource, step: number): number[] {
  const out: number[] = [];
  const target = new Uint8Array(step);
  for (;;) {
    const length = chunks.read(target);
    if (length === 0) return out;
    for (const byte of target.subarray(0, length)) out.push(byte);
  }
}

function whole(decode: (data: Uint8Array, max: number) => Uint8Array, data: Uint8Array) {
  try {
    return { bytes: [...decode(data, LIMIT)], damaged: false };
  } catch (error) {
    if (!(error instanceof FilterError)) throw error;
    const salvaged = error instanceof FilterDamageError ? error.salvaged : [];
    return { bytes: [...salvaged], damaged: true };
  }
}

const CASES = [
  ['', 'ASCII85'],
  ['<~', 'ASCII85'],
  ['9jqo^BlbD-BleB1DJ+*+F(f,q~>', 'ASCII85'],
  ['z z9jqo\n^Bl~>resto', 'ASCII85'],
  ['9jqo^Bl ~ >', 'ASCII85'],
  ['9jqo^Bl~x', 'ASCII85'],
  ['9jqo^{Bl', 'ASCII85'],
  ['9jqo^B', 'ASCII85'],
  ['uuuuu', 'ASCII85'],
  ['9jqo^Bl', 'ASCII85'],
  ['48 65 6C6c 6F>basura', 'ASCIIHex'],
  ['48656', 'ASCIIHex'],
  ['4865zz', 'ASCIIHex'],
] as const;

test('por trozos da los mismos bytes y los mismos daños que de una vez', () => {
  for (const [text, filter] of CASES) {
    const data = encoder.encode(text);
    const expected = whole(filter === 'ASCII85' ? decodeAscii85 : decodeAsciiHex, data);
    for (const step of [1, 3, 64]) {
      const create = filter === 'ASCII85' ? createAscii85Chunks : createAsciiHexChunks;
      const chunks = create(source(data, step));
      const bytes = drain(chunks, step);
      expect({ text, bytes, damaged: chunks.fault() !== undefined }).toEqual({ text, ...expected });
    }
  }
});

test('lee solo la entrada que necesita para lo que se le pide', () => {
  const input = source(encoder.encode('z'.repeat(1 << 22)), LIMIT * 4);
  createAscii85Chunks(input).read(new Uint8Array(16));
  expect(input.consumed()).toBeLessThanOrEqual(64 * 1024);
});
