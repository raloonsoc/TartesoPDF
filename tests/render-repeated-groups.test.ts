import { describe, expect, test } from 'bun:test';
import type { RepeatableGroup } from '../src/content/draw-target.ts';
import type { Matrix } from '../src/content/matrix.ts';
import { PathVerb } from '../src/content/path.ts';
import { createSurface } from '../src/raster/surface.ts';
import { createRasterTarget } from '../src/render/raster-target.ts';
import { form, renderSpec, WHITE } from './page-fixtures.ts';

const DRAWS = 1000;
const SIDE = 200;
const SQUARE = {
  verbs: Uint8Array.of(PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close),
  points: Float64Array.of(0, 0, 4, 0, 4, 4, 0, 4),
};
const FORM = {};
const ISOLATED = '/BBox [0 0 4 4] /Resources << >> /Group << /S /Transparency /I true >>';

function groupAt(x: number, y: number, look: number | undefined): RepeatableGroup {
  const matrix: Matrix = { a: 1, b: 0, c: 0, d: 1, e: x, f: y };
  return {
    request: {
      bounds: { left: x, top: y, right: x + 4, bottom: y + 4 },
      isolated: true,
      knockout: false,
      alpha: 1,
      blendMode: 'normal',
      softMask: undefined,
    },
    form: FORM,
    formWidth: 4,
    formHeight: 4,
    matrix,
    look: () => look,
  };
}

function drawMany(look: number | undefined, step: number) {
  const surface = createSurface(SIDE, SIDE, { red: 255, green: 255, blue: 255 });
  const target = createRasterTarget(surface);
  let paints = 0;
  let drawn = 0;
  for (let index = 0; index < DRAWS; index++) {
    const group = groupAt((index % 40) * step, Math.floor(index / 40) * step, look);
    const done = target.drawRepeatedGroup?.(group, (tile, matrix) => {
      paints += 1;
      tile.fillPath(SQUARE, 'nonzero', matrix, { red: 255, green: 0, blue: 0 });
    });
    if (done === true) drawn += 1;
  }
  return { surface: target.finish(), paints, drawn };
}

function gridPage(operators: string, before = '') {
  const cells = Array.from(
    { length: DRAWS },
    (_, index) => `q 1 0 0 1 ${(index % 20) * 5} ${(Math.floor(index / 20) % 20) * 5} cm /F Do Q`,
  );
  return renderSpec({
    content: `${before} ${cells.join('\n')}`,
    resources: '<< /XObject << /F 10 0 R >> >>',
    objects: [[10, form(operators, ISOLATED)]],
  });
}

describe('un grupo aislado pequeño que se repite muchas veces', () => {
  test('se pinta una sola vez y se copia', () => {
    const { paints, drawn, surface } = drawMany(0, 5);
    expect(paints).toBe(1);
    expect(drawn).toBeGreaterThan(DRAWS / 2);
    const last = (24 * 5 * SIDE + 39 * 5) * 4;
    expect([...surface.pixels.subarray(last, last + 4)]).toEqual([255, 0, 0, 255]);
  });

  test('se vuelve a pintar para cada posición dentro del píxel', () => {
    const { paints } = drawMany(0, 4.25);
    expect(paints).toBeGreaterThan(1);
    expect(paints).toBeLessThanOrEqual(16);
  });

  test('no se copia si lo que hereda no se puede comparar', () => {
    expect(drawMany(undefined, 5).drawn).toBe(0);
  });

  test('queda igual en la primera repetición y en la última', () => {
    const page = gridPage('0 0 1 rg 0 0 2 4 re f');
    expect(page.problems).toEqual([]);
    for (const origin of [0, 45, 95]) {
      expect(page.colorAt(origin + 1, 96)).toEqual([0, 0, 255]);
      expect(page.colorAt(origin + 3, 96)).toEqual([...WHITE]);
    }
  });

  test('respeta el recorte de la página', () => {
    const page = gridPage('0 0 1 rg 0 0 4 4 re f', '0 0 52 100 re W n');
    expect(page.colorAt(51, 1)).toEqual([0, 0, 255]);
    expect(page.colorAt(52, 1)).toEqual([...WHITE]);
  });

  test('hereda el color con el que se llama a cada copia', () => {
    const half = Array.from({ length: DRAWS }, () => '/F Do').join('\n');
    const page = renderSpec({
      content: `1 0 0 rg ${half} 0 0 1 rg 1 0 0 1 50 0 cm ${half}`,
      resources: '<< /XObject << /F 10 0 R >> >>',
      objects: [[10, form('0 0 4 4 re f', ISOLATED)]],
    });
    expect(page.colorAt(2, 2)).toEqual([255, 0, 0]);
    expect(page.colorAt(52, 2)).toEqual([0, 0, 255]);
  });
});
