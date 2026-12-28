import { describe, expect, test } from 'bun:test';
import { ImageError } from '../src/images/image-error.ts';
import {
  alignEntropy,
  consumeRestartMarker,
  createEntropyState,
  readEntropyBit,
  readEntropyBits,
} from '../src/images/jpeg-entropy.ts';
import { buildHuffmanTable, decodeHuffman } from '../src/images/jpeg-huffman.ts';

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function stuffed(
  values: readonly number[],
  fill: () => boolean,
): { data: number[]; ends: number[] } {
  const data: number[] = [];
  const ends: number[] = [];
  for (const value of values) {
    data.push(value);
    if (value === 0xff) {
      if (fill()) data.push(0xff, 0xff);
      data.push(0x00);
    }
    ends.push(data.length);
  }
  return { data, ends };
}

function bitsOf(values: readonly number[]): string {
  return values.map((value) => value.toString(2).padStart(8, '0')).join('');
}

describe('lector de entropía de JPEG', () => {
  test('entrega los mismos bits y deja la posición tras el último byte usado', () => {
    const next = random(11);
    for (let round = 0; round < 400; round++) {
      const values = Array.from({ length: 24 }, () =>
        next() < 0.3 ? 0xff : Math.floor(next() * 256),
      );
      const { data, ends } = stuffed(values, () => next() < 0.3);
      const state = createEntropyState(Uint8Array.from(data), 0);
      const expected = bitsOf(values);
      const limit = Math.floor(next() * expected.length);
      let used = 0;
      while (used < limit) {
        if (next() < 0.5) {
          expect(readEntropyBit(state)).toBe(Number(expected[used]));
          used += 1;
          continue;
        }
        const count = Math.min(1 + Math.floor(next() * 16), limit - used);
        expect(readEntropyBits(state, count)).toBe(parseInt(expected.slice(used, used + count), 2));
        used += count;
      }
      alignEntropy(state);
      expect(state.position).toBe(used === 0 ? 0 : (ends[Math.ceil(used / 8) - 1] ?? -1));
    }
  });

  test('solo falla al pedir bits que faltan, con el motivo de siempre', () => {
    const cases: readonly (readonly [number[], string])[] = [
      [[0xab, 0xcd], 'El stream JPEG está truncado'],
      [[0xab, 0xcd, 0xff], 'El stream JPEG está truncado tras 0xFF'],
      [[0xab, 0xcd, 0xff, 0xff], 'El stream JPEG está truncado tras 0xFF'],
      [[0xab, 0xcd, 0xff, 0xd9], 'Marcador inesperado 0xd9 dentro del scan JPEG'],
    ];
    for (const [data, message] of cases) {
      const state = createEntropyState(Uint8Array.from(data), 0);
      expect(readEntropyBits(state, 16)).toBe(0xabcd);
      expect(() => readEntropyBit(state)).toThrow(new ImageError(message));
    }
  });

  test('encuentra el marcador de reinicio justo tras los bits leídos', () => {
    const state = createEntropyState(Uint8Array.of(0x5a, 0xff, 0xd0, 0x81), 0);
    expect(readEntropyBits(state, 3)).toBe(2);
    consumeRestartMarker(state);
    expect(readEntropyBits(state, 8)).toBe(0x81);
  });

  test('decodifica códigos cortos y largos de Huffman, también al final de los datos', () => {
    const counts = new Uint8Array(17);
    counts[1] = 1;
    counts[2] = 1;
    counts[12] = 1;
    counts[16] = 1;
    const table = buildHuffmanTable(counts, Uint8Array.of(7, 8, 9, 10));
    const bits = ['0', '10', '110000000000', '1100000000010000', '0', '0'].join('');
    const bytes = (bits.match(/.{1,8}/g) ?? []).map((byte) => parseInt(byte.padEnd(8, '1'), 2));
    const state = createEntropyState(Uint8Array.from(bytes), 0);
    expect(Array.from({ length: 6 }, () => decodeHuffman(state, table))).toEqual([
      7, 8, 9, 10, 7, 7,
    ]);
  });

  test('rechaza un código que la tabla no tiene', () => {
    const counts = new Uint8Array(17);
    counts[2] = 1;
    const table = buildHuffmanTable(counts, Uint8Array.of(3));
    const state = createEntropyState(Uint8Array.of(0xff, 0x00, 0xff, 0x00), 0);
    expect(() => decodeHuffman(state, table)).toThrow('Código Huffman inválido en el stream JPEG');
  });
});
