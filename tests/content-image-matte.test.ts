import { expect, test } from 'bun:test';
import type { ComponentRows } from '../src/content/image-component-rows.ts';
import { createMaskedRows } from '../src/content/image-device-rows.ts';

const LEVELS = 256;

function singleRow(row: Uint8Array): ComponentRows {
  return { width: LEVELS, height: 1, validRows: 1, rows: () => [row].values() };
}

test('un color ya mezclado con negro se queda en su valor, sin pasar de su alfa', () => {
  const colors = new Uint8Array(LEVELS * 3);
  const alphas = new Uint8Array(LEVELS);
  for (let index = 0; index < LEVELS; index++) {
    alphas[index] = index;
    colors.set([index >> 1, 200, index], index * 3);
  }
  const declared = { width: LEVELS, height: 1 };
  const masks = { ...singleRow(alphas), matte: [0, 0, 0], declared };
  const row = createMaskedRows(LEVELS, 3, 'rgb', singleRow(colors), masks).next().value;
  for (let index = 0; index < LEVELS; index++) {
    expect([...row.subarray(index * 4, index * 4 + 4)]).toEqual([
      index >> 1,
      Math.min(200, index),
      index,
      index,
    ]);
  }
});
