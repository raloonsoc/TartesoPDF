import { afterEach, describe, expect, test } from 'bun:test';
import { constants, deflateSync } from 'node:zlib';
import { openInflateStream } from '../src/filters/inflate-stream.ts';
import {
  lateStartingThreads,
  neverStartingThreads,
  restoreThreads,
  stallingThreads,
} from './inflate-thread-fixtures.ts';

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

const GIVE_UP_CEILING_MILLISECONDS = 5_000;
const LATE_MILLISECONDS = 3_000;
const WINDOW_BYTES = 32_768;

function repetitive(): Uint8Array {
  const data = new Uint8Array(BYTES);
  data.set(noise().subarray(0, WINDOW_BYTES));
  for (let index = WINDOW_BYTES; index < BYTES; index += 1) {
    const distance = (index >> 16) % 2 === 0 ? WINDOW_BYTES : 1 + (index >> 18);
    data[index] = index % 4099 === 0 ? index >>> 12 : (data[index - distance] ?? 0);
  }
  return data;
}

describe('descompresión sin el hilo que no responde', () => {
  const original = repetitive();
  const data = deflateSync(original);

  afterEach(restoreThreads);

  test.each([
    ['bloques almacenados', { level: 0 }],
    ['códigos de Huffman fijos', { strategy: constants.Z_FIXED }],
    ['códigos dinámicos', { level: 9 }],
  ])('si el hilo nunca arranca, entrega los mismos bytes con %s', (_name, options) => {
    const threads = neverStartingThreads();
    const start = performance.now();

    const output = drain(deflateSync(original, options), 100_003);

    expect(Buffer.compare(output, original)).toBe(0);
    expect(performance.now() - start).toBeLessThan(GIVE_UP_CEILING_MILLISECONDS);
    expect(threads.map((thread) => thread.terminated)).toEqual([1]);
  });

  test.each([
    ['antes de entregar el primer byte', 0],
    ['a mitad de la imagen', 3],
  ])(
    'si el hilo se para %s, no repite ni pierde bytes',
    (_name, chunks) => {
      stallingThreads(chunks);
      const start = performance.now();

      const output = drain(data, 100_003);

      expect(Buffer.compare(output, original)).toBe(0);
      expect(performance.now() - start).toBeLessThan(GIVE_UP_CEILING_MILLISECONDS);
    },
    30_000,
  );

  test('un hilo que despierta tarde no escribe nada ni se queda vivo', async () => {
    const threads = lateStartingThreads(LATE_MILLISECONDS);
    const stream = openInflateStream(data, () => {});
    const output = new Uint8Array(BYTES);

    expect(stream.read(output)).toBe(BYTES);
    const [thread] = threads;
    expect(thread?.terminated).toBe(1);
    const left = new Uint8Array(thread?.shared ?? new ArrayBuffer(0)).slice();
    await thread?.closed;
    stream.close();

    expect(Buffer.compare(output, original)).toBe(0);
    expect(new Uint8Array(thread?.shared ?? new ArrayBuffer(0))).toEqual(left);
  }, 30_000);

  test('con el stream truncado entrega lo mismo que el hilo', () => {
    const truncated = data.subarray(0, data.length / 2);
    const expected = drain(truncated, 65_536);
    neverStartingThreads();

    const partial = drain(truncated, 65_536);

    expect(partial.length).toBeLessThan(BYTES);
    expect(Buffer.compare(partial, expected)).toBe(0);
  });

  test('con datos que no son Flate no entrega nada', () => {
    neverStartingThreads();

    expect(drain(new Uint8Array([1, 2, 3, 4, 5]), 16)).toHaveLength(0);
  });

  test('el trabajo en el hilo principal respeta el plazo', () => {
    neverStartingThreads();
    let expired = false;
    const stream = openInflateStream(data, () => {
      if (expired) throw new Error('plazo');
    });
    stream.read(new Uint8Array(1));
    expired = true;

    expect(() => stream.read(new Uint8Array(BYTES))).toThrow('plazo');
    stream.close();
  });
});
