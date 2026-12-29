import { describe, expect, test } from 'bun:test';
import { cosineOfDegrees, sineOfDegrees } from '../src/content/circular-functions.ts';
import { differences } from './calculator-differential.ts';

const LAST_PLACE = 2 ** -52;

describe('seno y coseno en grados', () => {
  test.each([
    [0, 0, 1],
    [30, 0.5, Math.sqrt(3) / 2],
    [45, Math.SQRT1_2, Math.SQRT1_2],
    [-60, -Math.sqrt(3) / 2, 0.5],
  ])('calcula los de %d grados', (degrees, sine, cosine) => {
    expect(Math.abs(sineOfDegrees(degrees) - sine)).toBeLessThanOrEqual(LAST_PLACE);
    expect(Math.abs(cosineOfDegrees(degrees) - cosine)).toBeLessThanOrEqual(LAST_PLACE);
  });

  test.each(['360', '720', '-360'])('la vuelta de %s grados cae en 360 y no en 0', (turn) => {
    const wide = [0, 1000];

    expect(differences(`{ pop ${turn} dup sin exch cos atan }`, wide, 1, [[0]])).toEqual([]);
    expect(Math.atan2(sineOfDegrees(360), cosineOfDegrees(360))).toBeLessThan(0);
    expect(Math.sign(sineOfDegrees(Number(turn)))).toBe(-Math.sign(Number(turn)));
  });

  test('no se aparta del seno y el coseno de la biblioteca', () => {
    let furthest = 0;
    for (let step = -40_000; step <= 40_000; step++) {
      const degrees = step * 0.7301;
      const radians = degrees / (180 / Math.PI);
      furthest = Math.max(
        furthest,
        Math.abs(sineOfDegrees(degrees) - Math.sin(radians)),
        Math.abs(cosineOfDegrees(degrees) - Math.cos(radians)),
      );
    }

    expect(furthest).toBeLessThanOrEqual(LAST_PLACE);
  });

  test.each(['sin', 'cos'])('da lo mismo por columnas con «%s» cerca y lejos del cero', (name) => {
    const near = Array.from({ length: 700 }, (_, index) => [(index - 350) * 1.37]);
    const far = [9e7, 9e7 + 1, -9e7, 1e12, -1e300, 5e-324, -0].map((value) => [value]);

    expect(differences(`{ ${name} }`, [-1e308, 1e308], 1, near)).toEqual([]);
    expect(differences(`{ ${name} }`, [-1e308, 1e308], 1, [...near, ...far])).toEqual([]);
  });
});
