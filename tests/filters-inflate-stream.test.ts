import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { openInflateStream } from '../src/filters/inflate-stream.ts';

const BYTES = 9 * 1024 * 1024;

function noise(): Uint8Array {
  let seed = 1;
  return Uint8Array.from({ length: BYTES }, () => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
    return seed >>> 24;
  });
}

function drain(data: Uint8Array, chunk: number): Uint8Array {
  const stream = openInflateStream(data, () => {});
  const output = new Uint8Array(BYTES + chunk);
  let length = 0;
  for (let read = 1; read > 0; length += read) {
    read = stream.read(output.subarray(length, length + chunk));
  }
  stream.close();
  return output.subarray(0, length);
}

describe('descompresión Flate por trozos', () => {
  const original = noise();
  const data = deflateSync(original);

  test('entrega los mismos bytes en el orden original', () => {
    expect(Buffer.compare(drain(data, 100_003), original)).toBe(0);
  });

  test('con el stream truncado entrega lo que hay', () => {
    const partial = drain(data.subarray(0, data.length / 2), 65_536);

    expect(partial.length).toBeGreaterThan(BYTES / 4);
    expect(partial.length).toBeLessThan(BYTES);
    expect(Buffer.compare(partial, original.subarray(0, partial.length))).toBe(0);
  });

  test('con datos que no son Flate no entrega nada', () => {
    expect(drain(new Uint8Array([1, 2, 3, 4, 5]), 16)).toHaveLength(0);
  });

  test('se puede cerrar sin leer hasta el final', () => {
    const stream = openInflateStream(data, () => {});

    expect(stream.read(new Uint8Array(10))).toBe(10);
    stream.close();
  });

  test('corta la espera cuando se agota el plazo', () => {
    const stream = openInflateStream(data, () => {
      throw new Error('plazo');
    });

    expect(() => stream.read(new Uint8Array(BYTES))).toThrow('plazo');
    stream.close();
  });
});
