import { describe, expect, test } from 'bun:test';
import { constants, deflateSync, inflateSync } from 'node:zlib';
import { FilterError, FilterLimitError } from '../src/filters/filter-error.ts';
import { decodeFlate } from '../src/filters/flate.ts';
import { DeflateWriter } from './flate-fixtures.ts';

function literalLengths(entries: Record<number, number>, count = 257): number[] {
  return Array.from({ length: count }, (_, symbol) => entries[symbol] ?? 0);
}

function acceptedByZlib(data: Uint8Array): boolean {
  try {
    inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH });
    return true;
  } catch {
    return false;
  }
}

function acceptedStrictly(data: Uint8Array): boolean {
  try {
    decodeFlate(data, 1 << 20, false);
    return true;
  } catch (error) {
    if (error instanceof FilterError) return false;
    throw error;
  }
}

const COMPLETE = literalLengths({ 0: 1, 256: 1 });

describe('árboles de Huffman', () => {
  test.each([
    ['completos', true, COMPLETE, [1, 1]],
    ['con un solo código de distancia', true, COMPLETE, [1]],
    ['sin códigos de distancia', true, COMPLETE, [0]],
    ['con un árbol de literales incompleto', false, literalLengths({ 0: 2, 256: 2 }), [0]],
    ['con códigos de más', false, literalLengths({ 0: 1, 1: 1, 256: 1 }), [0]],
    ['con distancias incompletas', false, COMPLETE, [2, 2]],
    ['con distancias de más', false, COMPLETE, [1, 1, 1]],
    ['sin el símbolo de fin de bloque', false, literalLengths({ 0: 1, 1: 1 }), [0]],
    ['con más de 286 literales', false, literalLengths({ 0: 1, 256: 1 }, 287), [0]],
    ['con más de 30 distancias', false, COMPLETE, [1, 1, ...Array<number>(29).fill(0)]],
  ])('%s se aceptan como en zlib', (_name, accepted, literals, distances) => {
    const data = new DeflateWriter().emptyDynamicBlock(literals, distances).flush();

    expect(acceptedByZlib(data)).toBe(accepted);
    expect(acceptedStrictly(data)).toBe(accepted);
  });
});

test('una cabecera zlib con la ventana fuera de rango no se acepta', () => {
  const data = new DeflateWriter().emptyFixedBlock().flush();
  data.set([0x88, 0x1c]);

  expect(acceptedByZlib(data)).toBe(false);
  expect(acceptedStrictly(data)).toBe(false);
});

test('streams mutados se aceptan enteros igual que en zlib, con los mismos bytes', () => {
  let state = 1;
  const random = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
  const source = Uint8Array.from({ length: 600 }, () => 97 + random(7));
  const streams = [0, 1, 9].map((level) =>
    deflateSync(source, { level, finishFlush: constants.Z_SYNC_FLUSH }),
  );
  const differences: string[] = [];
  for (let round = 0; round < 1500; round += 1) {
    const data = Uint8Array.from(streams[round % streams.length] ?? source);
    const at = random(round % 2 === 0 ? 40 : data.length);
    data[at] = (data[at] ?? 0) ^ (1 << random(8));
    if (!acceptedStrictly(data)) continue;
    const expected = inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH });
    if (!expected.equals(decodeFlate(data, 1 << 20, false))) differences.push(`ronda ${round}`);
  }

  expect(differences).toEqual([]);
});

describe('coste de la recuperación', () => {
  function blocks(count: number): Uint8Array {
    const writer = new DeflateWriter();
    for (let index = 0; index < count; index += 1) writer.emptyFixedBlock();
    return writer.flush();
  }

  test('los bloques vacíos se cobran aunque no produzcan salida', () => {
    let units = 0;
    const data = blocks(10_000);

    decodeFlate(data, 100, false, (work) => {
      units += work;
    });

    expect(units).toBeGreaterThan(20_000);
  });

  test('el cobro puede interrumpir un stream sin salida', () => {
    const stop = new Error('plazo agotado');
    let calls = 0;

    expect(() =>
      decodeFlate(blocks(10_000), 100, false, () => {
        calls += 1;
        if (calls === 3) throw stop;
      }),
    ).toThrow(stop);
  });

  test('el tope se aplica igual en modo estricto', () => {
    const corrupt = Uint8Array.from(deflateSync(new Uint8Array(1000)));
    corrupt[corrupt.length - 1] = (corrupt.at(-1) ?? 0) ^ 1;

    expect(() => decodeFlate(corrupt, 500, false)).toThrow(FilterLimitError);
  });
});
