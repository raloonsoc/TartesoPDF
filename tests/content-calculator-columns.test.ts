import { describe, expect, test } from 'bun:test';
import { differences } from './calculator-differential.ts';

const MAX = 2 ** 31 - 1;
const NATURALS = [0, 1, 2, 3, 6, 7, 255, 256, 65_535, 65_536, 2 ** 30, MAX - 1, MAX];
const DIVISORS = [1, 2, 3, 7, 10, 49, 98, 103, 255, 4093, 65_537, 2 ** 30, MAX - 1, MAX];

function pairs(values: readonly number[]): number[][] {
  return values.flatMap((left) => values.map((right) => [left, right]));
}

function nearMultiples(divisor: number): number[] {
  const largest = Math.floor(MAX / divisor);
  return [1, 2, 3, 1000, largest - 1, largest]
    .flatMap((times) => [times * divisor - 1, times * divisor, times * divisor + 1])
    .filter((value) => value >= 0 && value <= MAX);
}

describe('operaciones por columnas', () => {
  test.each(DIVISORS)('da el resto exacto al dividir entre %d', (divisor) => {
    const points = [...NATURALS, ...nearMultiples(divisor)].map((value) => [value]);

    expect(differences(`{ cvi abs ${divisor} mod }`, [0, MAX], 1, points)).toEqual([]);
  });

  test.each([3, -3, 0])('conserva el signo del resto de un negativo entre %d', (divisor) => {
    const points = [-7, -6, -1, 0, 1, 6, 7].map((value) => [value]);

    expect(differences(`{ cvi ${divisor} mod }`, [-10, 10], 1, points)).toEqual([]);
  });

  test.each(['and', 'or', 'xor'])('combina bits de naturales con «%s»', (operator) => {
    const domain = [0, MAX, 0, MAX];

    expect(differences(`{ cvi exch cvi ${operator} }`, domain, 1, pairs(NATURALS))).toEqual([]);
    expect(
      differences(`{ cvi exch cvi ${operator} 4095 and }`, domain, 1, pairs(NATURALS)),
    ).toEqual([]);
  });

  test.each(['and', 'or', 'xor'])('combina bits de negativos con «%s»', (operator) => {
    const values = [-MAX - 1, -MAX, -2, -1, 0, 1, 5, MAX];
    const domain = [-MAX - 1, MAX, -MAX - 1, MAX];

    expect(differences(`{ cvi exch cvi ${operator} }`, domain, 1, pairs(values))).toEqual([]);
  });

  test.each([
    'mul 0.5 add',
    'mul 3 mul',
    'add 7 add',
    'sub 2 mul',
    'sub 1 exch sub',
    'cvi exch cvi xor 255 and 3 mul 1 add 17 mod',
  ])('encadena operaciones con constantes en «%s»', (operations) => {
    const domain = [0, 1000, 0, 1000];
    const points = pairs([0, 0.1, 0.5, 1, 33.3, 999, 1000]);

    expect(differences(`{ ${operations} }`, domain, 1, points)).toEqual([]);
  });

  test('sigue valiendo cero lo que desborda en mitad de una cadena', () => {
    const points = pairs([-1e200, -1, 0, 1, 1e200]);

    expect(
      differences('{ mul 1e200 mul 1 add }', [-1e200, 1e200, -1e200, 1e200], 1, points),
    ).toEqual([]);
  });

  test('intercambia dos valores en ramas repetidas sin pisar ninguno', () => {
    const swaps = 'dup 50 lt { 3 -1 roll 1 add 3 1 roll exch 3 -1 roll 3 1 roll } if ';
    const domain = [0, 100, 0, 100, 0, 100];
    const points = pairs([0, 10, 49, 50, 51, 100]).flatMap(([x = 0, y = 0]) => [
      [x, y, 1],
      [x, y, 99],
    ]);

    expect(differences(`{ ${swaps.repeat(40)} }`, domain, 3, points)).toEqual([]);
  });

  test.each([1, 15, 16, 17, 513])('evalúa un lote de %d puntos', (count) => {
    const points = Array.from({ length: count }, (_, index) => [index % 100, (index * 7) % 100]);

    expect(
      differences('{ 2 copy lt { add } { mul 3 add } ifelse sin }', [0, 100, 0, 100], 1, points),
    ).toEqual([]);
  });
});
