import { expect, test } from 'bun:test';
import { MAX_CLIP_BUDGET_BYTES } from '../src/raster/clip-budget.ts';
import { openDocument } from '../src/render/open-document.ts';
import { pageBytes } from './page-fixtures.ts';

const SIDE = 400;
const CLIPS = 300;
const STEP = 0.2;
const SLOW_TEST_MILLISECONDS = 60_000;

function diamond(radius: number): string {
  return `${50 + radius} 50 m 50 ${50 + radius} l ${50 - radius} 50 l 50 ${50 - radius} l h`;
}

function nestedClips(): string {
  let content = '';
  for (let index = 0; index < CLIPS; index++) content += `q ${diamond(80 - index * STEP)} W n `;
  return content;
}

test(
  '300 recortes apilados se aplican todos',
  () => {
    const bytes = pageBytes({ content: `${nestedClips()} 0 g 0 0 100 100 re f` });

    const result = openDocument(bytes, { parallel: false }).renderPage(0, SIDE);

    const redAt = (x: number) => result.surface.pixels[(SIDE / 2) * SIDE * 4 + x * 4];
    const innermost = 80 - (CLIPS - 1) * STEP;
    const edge = (50 - innermost) * (SIDE / 100);
    expect(result.problems).toEqual([]);
    expect(redAt(Math.ceil(edge) + 2)).toBe(0);
    expect(redAt(Math.floor(edge) - 2)).toBe(255);
  },
  SLOW_TEST_MILLISECONDS,
);

test('el presupuesto de memoria de recortes es de 256 MiB por página', () => {
  expect(MAX_CLIP_BUDGET_BYTES).toBe(256 * 1024 * 1024);
});
