import { describe, expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { pageBytes, stream } from './page-fixtures.ts';

const LEVELS = 24;
const SIDE = 100;
const CELL = 128;
const SHOWN_CELL = 64;
const MEAN = [255 / 4, 0, (255 * 3) / 4];
const TOLERANCE = 2;
const FULL_CELL = `0 0 ${CELL} ${CELL}`;
const QUARTER_RED = `0 0 1 rg ${FULL_CELL} re f 1 0 0 rg 0 0 ${CELL / 2} ${CELL / 2} re f`;

function nestedPage(zoom: number) {
  const cell = `/PatternType 1 /PaintType 1 /TilingType 1 /BBox [${FULL_CELL}] /XStep ${CELL} /YStep ${CELL}`;
  const objects = Array.from({ length: LEVELS }, (_, index) => {
    const scale = index === 0 ? zoom : 0.5;
    const placement = `/Matrix [${scale} 0 0 ${scale} 0 0]`;
    const last = index + 1 === LEVELS;
    const resources = last ? '<< >>' : `<< /Pattern << /P ${11 + index} 0 R >> >>`;
    const content = last ? QUARTER_RED : `/Pattern cs /P scn ${FULL_CELL} re f`;
    return [10 + index, stream(content, `${cell} ${placement} /Resources ${resources}`)] as const;
  });
  const bytes = pageBytes({
    content: `/Pattern cs /P scn ${FULL_CELL} re f`,
    resources: '<< /Pattern << /P 10 0 R >> >>',
    objects,
  });
  const { surface, problems } = openDocument(bytes).renderPage(0, SIDE);
  const colorAt = (x: number, y: number): number[] => {
    const offset = ((surface.height - 1 - y) * surface.width + x) * 4;
    return [...surface.pixels.subarray(offset, offset + 3)];
  };
  return { colorAt, problems };
}

describe(`${LEVELS} mosaicos anidados, cada uno a la mitad de tamaño`, () => {
  test('ampliados enseñan el dibujo del más hondo', () => {
    const { colorAt, problems } = nestedPage((2 ** (LEVELS - 1) * SHOWN_CELL) / CELL);
    expect(problems).toEqual([]);
    for (const left of [0, SHOWN_CELL]) {
      expect(colorAt(left + 10, 10)).toEqual([255, 0, 0]);
      expect(colorAt(left + 34, 10)).toEqual([0, 0, 255]);
      expect(colorAt(left + 10, 34)).toEqual([0, 0, 255]);
    }
  });

  test('sin ampliar dejan el color medio', () => {
    const { colorAt, problems } = nestedPage(1);
    expect(problems).toEqual([]);
    for (const [x, y] of [
      [5, 5],
      [50, 50],
      [90, 33],
    ] as const) {
      for (const [channel, value] of colorAt(x, y).entries()) {
        expect(Math.abs(value - (MEAN[channel] ?? 0))).toBeLessThanOrEqual(TOLERANCE);
      }
    }
  });
});
