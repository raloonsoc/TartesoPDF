import { describe, expect, test } from 'bun:test';
import type { DrawTarget, RepeatableGroup } from '../src/content/draw-target.ts';
import type { Matrix } from '../src/content/matrix.ts';
import { PathVerb } from '../src/content/path.ts';
import {
  createSurface,
  createTransparentSurface,
  STRIPE_SHIFT,
  withStripes,
} from '../src/raster/surface.ts';
import {
  createGroupTiles,
  findTile,
  MIN_REPEATED_BYTES,
  MIN_REPEATED_DRAWS,
  storeTile,
} from '../src/render/group-tile-store.ts';
import { createRasterTarget } from '../src/render/raster-target.ts';
import { form, renderSpec, WHITE } from './page-fixtures.ts';

const DRAWS = 1000;
const EXTREME = MIN_REPEATED_BYTES + 1;
const WARM_UP = MIN_REPEATED_DRAWS + 44;
const HEAVY = ' '.repeat(Math.ceil((MIN_REPEATED_BYTES * 1.1) / MIN_REPEATED_DRAWS));
const RED = { red: 255, green: 0, blue: 0 };
const SIDE = 200;
const SQUARE = {
  verbs: Uint8Array.of(PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close),
  points: Float64Array.of(0, 0, 4, 0, 4, 4, 0, 4),
};
const FORM = {};
const ISOLATED = '/BBox [0 0 4 4] /Resources << >> /Group << /S /Transparency /I true >>';

function groupAt(
  x: number,
  y: number,
  look: number | undefined,
  repeatedBytes = EXTREME,
  matrix: Matrix = { a: 1, b: 0, c: 0, d: 1, e: x, f: y },
): RepeatableGroup {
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
    repeatedBytes,
    box: { left: 0, bottom: 0, right: 4, top: 4 },
    matrix,
    look: () => look,
  };
}

function drawMany(look: number | undefined, step: number, repeatedBytes = EXTREME) {
  const surface = createSurface(SIDE, SIDE, { red: 255, green: 255, blue: 255 });
  const target = createRasterTarget(surface);
  let paints = 0;
  let drawn = 0;
  for (let index = 0; index < DRAWS; index++) {
    const group = groupAt((index % 40) * step, Math.floor(index / 40) * step, look, repeatedBytes);
    const done = target.drawRepeatedGroup?.(group, (tile, matrix) => {
      paints += 1;
      tile.fillPath(SQUARE, 'nonzero', matrix, RED);
      return true;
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
    objects: [[10, form(`${operators}${HEAVY}`, ISOLATED)]],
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

  test('se dibuja siempre con exactitud mientras la página no repita demasiado contenido', () => {
    expect(drawMany(0, 4.25, MIN_REPEATED_BYTES).drawn).toBe(0);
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
      objects: [[10, form(`0 0 4 4 re f${HEAVY}`, ISOLATED)]],
    });
    expect(page.colorAt(2, 2)).toEqual([255, 0, 0]);
    expect(page.colorAt(52, 2)).toEqual([0, 0, 255]);
  });

  test('cada copia respeta su opacidad y su escala', () => {
    const cells = (offset: number) =>
      Array.from(
        { length: DRAWS / 2 },
        (_, index) =>
          `q .5 0 0 .5 ${offset + (index % 20) * 2} ${Math.floor(index / 20) * 2} cm /F Do Q`,
      ).join('\n');
    const page = renderSpec({
      content: `${cells(0)} /Half gs ${cells(50)} q 1 0 0 1 50 60 cm /F Do Q`,
      resources: '<< /XObject << /F 10 0 R >> /ExtGState << /Half << /ca .5 >> >> >>',
      objects: [[10, form(`0 0 1 rg 0 0 2 4 re f${HEAVY}`, ISOLATED)]],
    });
    expect(page.problems).toEqual([]);
    expect(page.colorAt(38, 48)).toEqual([0, 0, 255]);
    expect(page.colorAt(39, 48)).toEqual([...WHITE]);
    for (const [x, y] of [
      [88, 48],
      [50, 62],
      [51, 62],
    ] as const) {
      const [red = 0, , blue] = page.colorAt(x, y);
      expect(Math.abs(red - 127.5)).toBeLessThanOrEqual(1);
      expect(blue).toBe(255);
    }
    expect(page.colorAt(89, 48)).toEqual([...WHITE]);
    expect(page.colorAt(52, 62)).toEqual([...WHITE]);
  });
});

function groupForm(operators: string, box: string, resources = '<< >>') {
  const extra = `/BBox [${box}] /Resources ${resources} /Group << /S /Transparency /I true >>`;
  return form(`${operators}${HEAVY}`, extra);
}

describe('la copia de un grupo repetido', () => {
  const warmUp = Array.from({ length: WARM_UP }, () => 'q 1 0 0 1 -990 90 cm /F Do Q').join('\n');

  test('cae en su sitio aunque la caja esté lejos del origen y cambie un poco la escala', () => {
    const page = renderSpec({
      content: `${warmUp} q 1.005 0 0 1 -980 75 cm /F Do Q`,
      resources: '<< /XObject << /F 10 0 R >> >>',
      objects: [[10, groupForm('0 g 1000 0 4 4 re f', '1000 0 1004 4')]],
    });
    expect(page.problems).toEqual([]);
    expect(page.colorAt(12, 92)).toEqual([0, 0, 0]);
    expect(page.colorAt(26, 77)).toEqual([0, 0, 0]);
    expect(page.colorAt(21, 77)).toEqual([...WHITE]);
  });

  test('no mezcla el negro CMYK de una máscara con el de otra', () => {
    const draws = Array.from({ length: WARM_UP }, () => '/F Do').join('\n');
    const mask = (space: string, content: string) =>
      form(
        content,
        `/BBox [0 0 100 100] /Resources << /XObject << /F 10 0 R >> >> /Group << /S /Transparency /CS /${space} >>`,
      );
    const colorWith = (repeats: string) =>
      renderSpec({
        content: `q /R gs 0 g 50 50 10 10 re f Q q /C gs 0 g 0 0 4 4 re f Q`,
        resources:
          '<< /ExtGState << /R << /SMask << /S /Luminosity /G 11 0 R >> >> /C << /SMask << /S /Luminosity /G 12 0 R >> >> >> >>',
        objects: [
          [10, groupForm('0 0 0 1 k 0 0 4 4 re f', '0 0 4 4')],
          [11, mask('DeviceRGB', repeats)],
          [12, mask('DeviceCMYK', '/F Do')],
        ],
      }).colorAt(2, 2);
    expect(colorWith(draws)).toEqual(colorWith('/F Do'));
  });

  test('no se guarda si al pintarla se alcanza un límite', () => {
    const levels = 63;
    const link = (next: number) =>
      `/BBox [0 0 100 100] /Resources << /XObject << /N ${next} 0 R >> >>`;
    const chain = Array.from({ length: levels }, (_, index) => {
      const next = index + 1 === levels ? 10 : 21 + index;
      return [20 + index, form('/N Do', link(next))] as const;
    });
    const draws = Array.from({ length: MIN_REPEATED_DRAWS }, () => '/F Do').join('\n');
    const page = renderSpec({
      content: `${draws} q 1 0 0 1 50 50 cm /Deep Do Q q 1 0 0 1 20 0 cm /F Do Q`,
      resources: '<< /XObject << /F 10 0 R /Deep 20 0 R >> >>',
      objects: [
        [10, groupForm('/S Do', '0 0 4 4', '<< /XObject << /S 11 0 R >> >>')],
        [11, form('0 g 0 0 4 4 re f', '/BBox [0 0 4 4] /Resources << >>')],
        ...chain,
      ],
    });
    expect(page.problems.join()).toContain('anidamiento');
    expect(page.colorAt(21, 2)).toEqual([0, 0, 0]);
  });
});

describe('con muchas repeticiones de un grupo pequeño', () => {
  const pageWith = (
    last: string,
    objects: readonly (readonly [number, ReturnType<typeof form>])[],
  ) =>
    renderSpec({
      content: last,
      resources: '<< /XObject << /F 10 0 R >> >>',
      objects,
    });
  const lightForm = (operators: string, box: string, resources = '<< >>') =>
    form(operators, `/BBox [${box}] /Resources ${resources} /Group << /S /Transparency /I true >>`);

  test('los desplazamientos pequeños de los grupos anidados se suman', () => {
    const levels = 20;
    const nested = Array.from({ length: levels }, (_, index) => {
      const last = index + 1 === levels;
      const content = last ? '0 g 2 2 2 2 re f' : 'q 1 0 0 1 .12 0 cm /N Do Q';
      const resources = last ? '<< >>' : `<< /XObject << /N ${11 + index} 0 R >> >>`;
      return [10 + index, lightForm(content, '-10 -10 20 20', resources)] as const;
    });
    const repeated = Array.from({ length: WARM_UP }, () => 'q 1 0 0 1 50 50 cm /F Do Q');
    const page = pageWith(`${repeated.join('\n')} /F Do`, nested);
    expect(page.problems).toEqual([]);
    expect(page.colorAt(2, 2)).toEqual([...WHITE]);
    expect(page.colorAt(5, 2)).toEqual([0, 0, 0]);
  });

  test('un grupo finísimo no desaparece', () => {
    const repeated = Array.from({ length: WARM_UP }, () => 'q 20 0 0 .025 10 50 cm /F Do Q');
    const visible = Array.from({ length: 100 }, () => 'q 20 0 0 .025 10 10 cm /F Do Q');
    const page = pageWith([...repeated, ...visible].join('\n'), [
      [10, lightForm('0 g 0 0 1 1 re f', '0 0 1 1')],
    ]);
    expect(Math.abs((page.colorAt(20, 10)[0] ?? 0) - 255 * 0.975 ** 100)).toBeLessThan(6);
  });
});

test.each([
  ['grandes', 64, 5000],
  ['de un píxel', 1, 300_000],
])(
  'las copias guardadas %s no pasan de 64 MiB, contando lo que ocupa cada entrada',
  (_, side, count) => {
    const limit = 64 * 1024 * 1024;
    const entryBytes = 256;
    const surface = createTransparentSurface(side, side);
    const tiles = createGroupTiles();
    let kept = 0;
    for (let index = 0; index < count; index++) {
      storeTile(tiles, FORM, `${index}`, { surface, left: 0, top: 0 });
      if (findTile(tiles, FORM, `${index}`) !== undefined) kept += 1;
    }
    expect(kept).toBeGreaterThan(0);
    expect(kept * (surface.pixels.byteLength + entryBytes)).toBeLessThanOrEqual(limit);
  },
);

describe('la copia redondeada de un grupo', () => {
  const tall: Matrix = { a: 1, b: 0, c: 0, d: -1.215, e: 20, f: 84.87 };

  function drawTall(stripe: number | undefined): Uint8ClampedArray {
    const paper = createSurface(SIDE, SIDE, { red: 255, green: 255, blue: 255 });
    const surface =
      stripe === undefined ? paper : withStripes(paper, { index: stripe, count: 2, offset: 0 });
    const target = createRasterTarget(surface);
    for (let index = 0; index < DRAWS; index++) {
      const group = groupAt(20, 80.01, 0, EXTREME, tall);
      target.drawRepeatedGroup?.(group, (tile, matrix) => {
        tile.fillPath(SQUARE, 'nonzero', matrix, RED);
        return true;
      });
    }
    return target.finish().pixels;
  }

  test('sale igual en una pieza que repartida por franjas', () => {
    const whole = drawTall(undefined);
    const shares = [drawTall(0), drawTall(1)];
    for (let row = 76; row < 88; row++) {
      const at = (row * SIDE + 21) * 4 + 1;
      expect(shares[(row >> STRIPE_SHIFT) % 2]?.[at]).toBe(whole[at] ?? -1);
    }
  });

  function countPaints(paint: (tile: DrawTarget, matrix: Matrix) => boolean): number {
    const surface = createSurface(SIDE, SIDE, { red: 255, green: 255, blue: 255 });
    const target = createRasterTarget(surface, undefined, undefined, 0);
    let paints = 0;
    for (let index = 0; index < WARM_UP; index++) {
      target.drawRepeatedGroup?.(groupAt(0, 0, 0), (tile, matrix) => {
        paints += 1;
        return paint(tile, matrix);
      });
    }
    return paints;
  }

  test('se renuncia a la copia si el redondeo deformaría mucho el grupo', () => {
    const target = createRasterTarget(
      createSurface(SIDE, SIDE, { red: 255, green: 255, blue: 255 }),
    );
    const flat: Matrix = { a: 5, b: 0, c: 5, d: 0.00625, e: 0, f: 50 };
    for (let index = 0; index < WARM_UP; index++) {
      const done = target.drawRepeatedGroup?.(groupAt(0, 50, 0, EXTREME, flat), () => true);
      expect(done).toBe(false);
    }
  });

  test('no se guarda si se interpretó con problemas', () => {
    expect(countPaints(() => true)).toBe(1);
    expect(countPaints(() => false)).toBe(WARM_UP - MIN_REPEATED_DRAWS);
  });

  test('no se guarda si se dibujó degradada por falta de memoria', () => {
    const style = {
      width: 1,
      cap: 'butt',
      join: 'miter',
      miterLimit: 10,
      dash: { lengths: [], phase: 0 },
    } as const;
    const half = { alpha: 0.5, blendMode: 'normal', softMask: undefined } as const;
    const paints = countPaints((tile, matrix) => {
      tile.beginObject?.();
      tile.fillPath(SQUARE, 'nonzero', matrix, RED, half);
      tile.strokePath(SQUARE, style, matrix, RED, half);
      tile.endObject?.();
      return true;
    });
    expect(paints).toBe(WARM_UP - MIN_REPEATED_DRAWS);
  });

  test('conserva lo que ya se había pintado al agotarse el trabajo', () => {
    const surface = createSurface(SIDE, SIDE, { red: 255, green: 255, blue: 255 });
    let spent = false;
    const target = createRasterTarget(surface, () => {
      if (spent) throw new RangeError('agotado');
    });
    const draw = () => {
      for (let index = 0; index < WARM_UP; index++) {
        target.drawRepeatedGroup?.(groupAt(0, 0, 0), (tile, matrix) => {
          tile.fillPath(SQUARE, 'nonzero', matrix, RED);
          spent = true;
          throw new RangeError('agotado');
        });
      }
    };
    expect(draw).toThrow('agotado');
    expect([...target.finish().pixels.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
  });
});
