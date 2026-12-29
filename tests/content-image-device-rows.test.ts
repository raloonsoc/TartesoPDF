import { expect, test } from 'bun:test';
import { premultiplyRow } from '../src/content/image-device-rows.ts';

const LEVELS = 256;

test('cada componente se multiplica por su opacidad y se redondea al entero más cercano', () => {
  const alphas = new Uint8Array(LEVELS);
  const colors = new Uint8Array(LEVELS * 3);
  const output = new Uint8Array(LEVELS * 4);
  for (let level = 0; level < LEVELS; level++) {
    alphas[level] = level;
  }
  for (let level = 0; level < LEVELS; level++) {
    for (let x = 0; x < LEVELS; x++) {
      colors.set([level, LEVELS - 1 - level, (level * 7) % LEVELS], x * 3);
    }
    premultiplyRow(colors, alphas, output, LEVELS);
    const expected = Array.from({ length: LEVELS }, (_, alpha) => [
      ...[level, LEVELS - 1 - level, (level * 7) % LEVELS].map((value) =>
        Math.round((value * alpha) / 255),
      ),
      alpha,
    ]).flat();
    expect([...output]).toEqual(expected);
  }
});
