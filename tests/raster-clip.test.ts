import { describe, expect, test } from 'bun:test';
import { intersectPathClip } from '../src/raster/clip.ts';
import {
  closeClipScope,
  createClipBudget,
  forgetRecent,
  MAX_CLIP_BUDGET_BYTES,
  openClipScope,
} from '../src/raster/clip-budget.ts';
import { createFlood, floodClip, floodsClip, settleFlood } from '../src/raster/clip-flood.ts';
import { ROW_FIELDS } from '../src/raster/clip-mask.ts';
import type { Clip } from '../src/raster/clip-region.ts';
import { drawImage, type RasterImage } from '../src/raster/draw-image.ts';
import { fillPath } from '../src/raster/fill.ts';
import { type Matrix, type Path, PathVerb } from '../src/raster/path.ts';
import { RasterError } from '../src/raster/raster-error.ts';
import { strokePath } from '../src/raster/stroke.ts';
import { type Color, createSurface, type Surface } from '../src/raster/surface.ts';
import { workLimit } from './work-limit.ts';

const WHITE: Color = { red: 255, green: 255, blue: 255 };
const BLACK: Color = { red: 0, green: 0, blue: 0 };
const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

type Point = readonly [number, number];

function buildPath(...commands: (readonly [number, ...Point[]])[]): Path {
  const verbs: number[] = [];
  const points: number[] = [];
  for (const command of commands) {
    verbs.push(command[0]);
    for (let index = 1; index < command.length; index++) {
      const point = command[index];
      if (point === undefined || typeof point === 'number') continue;
      points.push(point[0], point[1]);
    }
  }
  return { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
}

function polygon(...rings: readonly (readonly Point[])[]): Path {
  const commands: (readonly [number, ...Point[]])[] = [];
  for (const ring of rings) {
    const [first, ...rest] = ring;
    if (first === undefined) continue;
    commands.push([PathVerb.move, first]);
    for (const point of rest) commands.push([PathVerb.line, point]);
    commands.push([PathVerb.close]);
  }
  return buildPath(...commands);
}

function rectangle(x0: number, y0: number, x1: number, y1: number): Path {
  return polygon([
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ]);
}

function redAt(surface: Surface, x: number, y: number): number {
  return surface.pixels[(y * surface.width + x) * 4] ?? -1;
}

function pixel(surface: Surface, x: number, y: number): readonly number[] {
  const index = (y * surface.width + x) * 4;
  return [
    surface.pixels[index] ?? -1,
    surface.pixels[index + 1] ?? -1,
    surface.pixels[index + 2] ?? -1,
    surface.pixels[index + 3] ?? -1,
  ];
}

function solidImage(
  width: number,
  height: number,
  red: number,
  green: number,
  blue: number,
): RasterImage {
  const row = new Uint8Array(width * 3);
  for (let x = 0; x < width; x++) {
    row[x * 3] = red;
    row[x * 3 + 1] = green;
    row[x * 3 + 2] = blue;
  }
  return {
    width,
    height,
    rows() {
      let index = 0;
      return {
        next() {
          if (index >= height) return { done: true, value: undefined };
          index += 1;
          return { done: false, value: row };
        },
      };
    },
  };
}

function intersected(...request: Parameters<typeof intersectPathClip>): Clip {
  return intersectPathClip(...request).clip;
}

describe('Recortes en raster', () => {
  test('un rectángulo alineado con los píxeles usa solo límites, sin máscara', () => {
    const surface = createSurface(10, 10, WHITE);
    const clip = intersected(surface, undefined, rectangle(2, 3, 7, 8), 'nonzero');
    expect(clip.mask).toBeUndefined();
    expect([clip.left, clip.top, clip.right, clip.bottom]).toEqual([2, 3, 7, 8]);
    fillPath(surface, rectangle(0, 0, 10, 10), 'nonzero', BLACK, clip);
    expect(pixel(surface, 1, 1)).toEqual([255, 255, 255, 255]);
    expect(pixel(surface, 2, 3)).toEqual([0, 0, 0, 255]);
    expect(pixel(surface, 6, 7)).toEqual([0, 0, 0, 255]);
    expect(pixel(surface, 7, 8)).toEqual([255, 255, 255, 255]);
  });

  test('dos recortes fraccionarios solapados multiplican sus coberturas antialias', () => {
    const surface = createSurface(10, 10, WHITE);
    let clip = intersected(surface, undefined, rectangle(0, 0, 5.5, 10), 'nonzero');
    clip = intersected(surface, clip, rectangle(0, 0, 10, 5.5), 'nonzero');
    expect(clip.mask).toBeDefined();
    fillPath(surface, rectangle(0, 0, 10, 10), 'nonzero', BLACK, clip);
    expect(redAt(surface, 0, 0)).toBe(0);
    expect(redAt(surface, 5, 0)).toBe(128);
    expect(redAt(surface, 0, 5)).toBe(128);
    expect(redAt(surface, 5, 5)).toBe(191);
    expect(redAt(surface, 6, 6)).toBe(255);
  });

  test('un recorte rectangular estrecha los límites de una máscara sin copiarla', () => {
    const surface = createSurface(10, 10, WHITE);
    const fractional = intersected(surface, undefined, rectangle(0, 0, 5.5, 10), 'nonzero');
    const cropped = intersected(surface, fractional, rectangle(0, 0, 3, 10), 'nonzero');
    expect(cropped.mask).toBe(fractional.mask);
    expect([cropped.left, cropped.top, cropped.right, cropped.bottom]).toEqual([0, 0, 3, 10]);
    const contained = intersected(surface, cropped, rectangle(-5, -5, 20, 20), 'nonzero');
    expect(contained).toBe(cropped);
  });

  test('un recorte general fraccionario multiplica la máscara anterior', () => {
    const surface = createSurface(10, 10, WHITE);
    const first = intersected(surface, undefined, rectangle(0, 0, 5.5, 10), 'nonzero');
    const triangle = polygon([
      [0, 0],
      [10, 0],
      [0, 10],
    ]);
    const clip = intersected(surface, first, triangle, 'nonzero');
    fillPath(surface, rectangle(0, 0, 10, 10), 'nonzero', BLACK, clip);
    expect(redAt(surface, 2, 5)).toBe(0);
    expect(redAt(surface, 5, 1)).toBe(128);
    expect(redAt(surface, 7, 5)).toBe(255);
    expect(redAt(surface, 3, 8)).toBe(255);
  });

  test('respeta nonzero y even-odd al construir el recorte', () => {
    const rings = [
      [
        [2, 2],
        [8, 2],
        [8, 8],
        [2, 8],
      ],
      [
        [4, 4],
        [6, 4],
        [6, 6],
        [4, 6],
      ],
    ] as const;
    const nonzeroSurface = createSurface(10, 10, WHITE);
    const nonzeroClip = intersected(
      nonzeroSurface,
      undefined,
      polygon(rings[0], rings[1]),
      'nonzero',
    );
    fillPath(nonzeroSurface, rectangle(0, 0, 10, 10), 'nonzero', BLACK, nonzeroClip);
    expect(redAt(nonzeroSurface, 5, 5)).toBe(0);

    const evenOddSurface = createSurface(10, 10, WHITE);
    const evenOddClip = intersected(
      evenOddSurface,
      undefined,
      polygon(rings[0], rings[1]),
      'even-odd',
    );
    fillPath(evenOddSurface, rectangle(0, 0, 10, 10), 'nonzero', BLACK, evenOddClip);
    expect(redAt(evenOddSurface, 3, 3)).toBe(0);
    expect(redAt(evenOddSurface, 5, 5)).toBe(255);
  });

  test('un path vacío, un rectángulo nulo o una intersección vacía recortan todo', () => {
    const surface = createSurface(10, 10, WHITE);
    const emptyPath = buildPath();
    const cases: Clip[] = [
      intersected(surface, undefined, emptyPath, 'nonzero'),
      intersected(surface, undefined, rectangle(2, 2, 2, 8), 'nonzero'),
      intersected(surface, undefined, rectangle(20, 20, 30, 30), 'nonzero'),
    ];
    const first = intersected(surface, undefined, rectangle(0, 0, 4, 4), 'nonzero');
    cases.push(intersected(surface, first, rectangle(6, 6, 10, 10), 'nonzero'));
    for (const clip of cases) {
      fillPath(surface, rectangle(0, 0, 10, 10), 'nonzero', BLACK, clip);
    }
    expect([...surface.pixels.slice(0, 4)]).toEqual([255, 255, 255, 255]);
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 10; x++) {
        expect(redAt(surface, x, y)).toBe(255);
      }
    }
  });

  test('el recorte también se aplica a trazos', () => {
    const surface = createSurface(10, 10, WHITE);
    const clip = intersected(surface, undefined, rectangle(0, 0, 5, 10), 'nonzero');
    strokePath(
      surface,
      buildPath([PathVerb.move, [0, 5]], [PathVerb.line, [10, 5]]),
      {
        width: 4,
        cap: 'butt',
        join: 'miter',
        miterLimit: 10,
        dash: { lengths: [], phase: 0 },
      },
      IDENTITY,
      BLACK,
      clip,
    );
    expect(redAt(surface, 2, 4)).toBe(0);
    expect(redAt(surface, 7, 4)).toBe(255);
  });

  test('el recorte se aplica a imágenes alineadas y giradas', () => {
    const alignedSurface = createSurface(10, 10, WHITE);
    const alignedClip = intersected(alignedSurface, undefined, rectangle(0, 0, 5, 10), 'nonzero');
    drawImage(
      alignedSurface,
      solidImage(2, 2, 10, 20, 30),
      { a: 5, b: 0, c: 0, d: -5, e: 0, f: 10 },
      undefined,
      alignedClip,
    );
    expect(pixel(alignedSurface, 2, 2)).toEqual([10, 20, 30, 255]);
    expect(pixel(alignedSurface, 7, 2)).toEqual([255, 255, 255, 255]);

    const rotatedSurface = createSurface(10, 10, WHITE);
    const rotatedClip = intersected(rotatedSurface, undefined, rectangle(0, 0, 5, 10), 'nonzero');
    drawImage(
      rotatedSurface,
      solidImage(2, 2, 80, 40, 20),
      { a: 0, b: 5, c: -5, d: 0, e: 5, f: 0 },
      undefined,
      rotatedClip,
    );
    expect(pixel(rotatedSurface, 2, 5)).toEqual([80, 40, 20, 255]);
    expect(pixel(rotatedSurface, 7, 5)).toEqual([255, 255, 255, 255]);
  });

  test('el recorte fraccionario suaviza también los bordes de una imagen', () => {
    const surface = createSurface(10, 10, WHITE);
    const clip = intersected(surface, undefined, rectangle(0, 0, 5.5, 10), 'nonzero');
    drawImage(
      surface,
      solidImage(2, 2, 255, 0, 0),
      { a: 5, b: 0, c: 0, d: -5, e: 0, f: 10 },
      undefined,
      clip,
    );
    expect(pixel(surface, 4, 2)).toEqual([255, 0, 0, 255]);
    expect(pixel(surface, 5, 2)).toEqual([255, 128, 128, 255]);
    expect(pixel(surface, 6, 2)).toEqual([255, 255, 255, 255]);
  });

  test('las imágenes recortadas siguen gastando el presupuesto compartido', () => {
    const surface = createSurface(2, 2, WHITE);
    const clip = intersected(surface, undefined, rectangle(0, 0, 1, 2), 'nonzero');
    const image = solidImage(1, 1, 0, 0, 0);
    const aligned = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const rotated = { a: 1, b: 1, c: -1, d: 1, e: 1, f: 0 };
    const budget = workLimit(21);
    drawImage(surface, image, aligned, budget, clip);
    expect(() => drawImage(surface, image, rotated, budget, clip)).toThrow(RasterError);
  });

  test('el presupuesto limita la expansión de curvas incluso fuera del lienzo', () => {
    const surface = createSurface(10, 10, WHITE);
    for (const curve of [
      buildPath([PathVerb.move, [0, -1]], [PathVerb.quadratic, [0, -10000], [1, -1]]),
      buildPath([PathVerb.move, [0, -1]], [PathVerb.cubic, [0, -10000], [1, -10000], [1, -1]]),
    ]) {
      const budget = createClipBudget();
      budget.remainingWork = 10;
      expect(() => intersected(surface, undefined, curve, 'nonzero', budget)).toThrow(RasterError);
    }
  });

  test('el tope por recorte incluye los segmentos generados sin presupuesto de página', () => {
    const surface = createSurface(10, 10, WHITE);
    const verbs = new Uint8Array(20_001).fill(PathVerb.quadratic);
    verbs[0] = PathVerb.move;
    const points = new Float64Array(80_002);
    points[1] = -1;
    for (let i = 3; i < points.length; i += 4) {
      points[i] = -100000;
      points[i + 2] = -1;
    }
    expect(() => intersected(surface, undefined, { verbs, points }, 'nonzero')).toThrow(
      'segmentos',
    );
  });

  test('un rectángulo también respeta el presupuesto de trabajo antes de reconocerlo', () => {
    const budget = createClipBudget();
    budget.remainingWork = 1;
    const surface = createSurface(10, 10, WHITE);
    expect(() => intersected(surface, undefined, rectangle(0, 0, 8, 8), 'nonzero', budget)).toThrow(
      RasterError,
    );
  });

  test('encadenar recortes no reserva memoria por cada uno', () => {
    const surface = createSurface(64, 64, WHITE);
    const budget = createClipBudget();
    const shape = polygon([
      [32, 2],
      [62, 32],
      [32, 62],
      [2, 32],
    ]);
    let { clip, owned } = intersectPathClip(surface, undefined, shape, 'nonzero', budget, true);
    const remaining = budget.remainingMaskBytes;

    for (let index = 0; index < 20_000; index++) {
      ({ clip, owned } = intersectPathClip(surface, clip, shape, 'nonzero', budget, owned));
    }

    expect(budget.remainingMaskBytes).toBe(remaining);
    fillPath(surface, rectangle(0, 0, 64, 64), 'nonzero', BLACK, clip);
    expect(redAt(surface, 32, 32)).toBe(0);
    expect(redAt(surface, 4, 4)).toBe(255);
  });

  test('una fila con muchos tramos opacos mezcla cada borde una sola vez', () => {
    const clips = [7, 12, 4, 9, 6, 10].reduce<{ x: number; rings: Point[][] }>(
      ({ x, rings }, width) => ({
        x: x + width + 2,
        rings: [
          ...rings,
          [
            [x + 0.5, 0],
            [x + width + 0.5, 0],
            [x + width + 0.5, 4],
            [x + 0.5, 4],
          ],
        ],
      }),
      { x: 0, rings: [] },
    );
    const surface = createSurface(80, 4, WHITE);
    const expected = createSurface(80, 4, WHITE);
    const clip = intersected(surface, undefined, polygon(...clips.rings), 'nonzero');
    const cover = rectangle(0, 0, 80, 4);
    fillPath(expected, cover, 'nonzero', BLACK, clip);

    if (!floodsClip(cover, clip)) throw new Error('El relleno debería cubrir el recorte');
    const flood = createFlood(surface);
    floodClip(flood, clip, BLACK);
    settleFlood(flood);

    expect(surface.pixels).toEqual(expected.pixels);
  });

  test('un recorte compartido se copia antes de estrecharlo', () => {
    const surface = createSurface(16, 16, WHITE);
    const shared = intersected(
      surface,
      undefined,
      polygon([
        [8, 0],
        [16, 8],
        [8, 16],
        [0, 8],
      ]),
      'nonzero',
    );
    const before = shared.mask?.slice();

    const narrowed = intersected(
      surface,
      shared,
      polygon([
        [8, 4],
        [12, 8],
        [8, 12],
        [4, 8],
      ]),
      'nonzero',
    );

    expect(shared.mask).toEqual(before);
    expect(narrowed.mask).not.toBe(shared.mask);
  });

  test('el presupuesto de memoria y trabajo de recortes corta antes de reservar', () => {
    const surface = createSurface(10, 10, WHITE);
    const triangle = polygon([
      [1, 1],
      [9, 1],
      [5, 9],
    ]);
    const noBytes = createClipBudget();
    noBytes.remainingMaskBytes = 0;
    expect(() => intersected(surface, undefined, triangle, 'nonzero', noBytes)).toThrow(
      RasterError,
    );
    const noWork = createClipBudget();
    noWork.remainingWork = 1;
    expect(() => intersected(surface, undefined, triangle, 'nonzero', noWork)).toThrow(RasterError);
  });
});

describe('cuenta de la memoria de los recortes', () => {
  const surface = createSurface(64, 64, WHITE);
  const first = rectangle(0.5, 0, 63.5, 64);
  const second = rectangle(0.25, 0, 63.25, 64);

  function session() {
    const budget = createClipBudget();
    const clip = (shape: Path) =>
      intersectPathClip(surface, undefined, shape, 'nonzero', budget).clip;
    const scoped = (draw: () => void) => {
      const scope = openClipScope(budget);
      draw();
      closeClipScope(budget, scope);
    };
    const used = () => MAX_CLIP_BUDGET_BYTES - budget.remainingMaskBytes;
    return { clip, scoped, used };
  }

  test('la caché sigue costando lo que conserva y lo devuelve al sustituirlo', () => {
    const { clip, scoped, used } = session();

    scoped(() => clip(first));
    const one = used();
    scoped(() => clip(second));

    expect(one).toBeGreaterThan(0);
    expect(used()).toBe(one);
  });

  test('una máscara que otro estado sigue usando no se devuelve al salir de la caché', () => {
    const { clip, scoped, used } = session();
    scoped(() => clip(first));
    const one = used();

    clip(first);
    scoped(() => clip(second));

    expect(used()).toBe(2 * one);
  });

  test('lo que se usó dentro de un q cerrado se devuelve al sustituirlo más adentro', () => {
    const { clip, scoped, used } = session();
    scoped(() => clip(first));
    const one = used();

    scoped(() => clip(first));
    scoped(() => scoped(() => clip(second)));
    scoped(() => clip(first));

    expect(used()).toBe(one);
  });

  test('una máscara sustituida mientras un q la usa se devuelve al cerrarlo', () => {
    const { clip, scoped, used } = session();
    scoped(() => clip(first));
    const one = used();

    scoped(() => {
      clip(first);
      clip(second);
      expect(used()).toBe(2 * one);
    });

    expect(used()).toBe(one);
  });

  test('cada máscara cobra también los metadatos de sus filas', () => {
    const { clip, used } = session();

    const made = clip(
      polygon([
        [0, 0],
        [10, 0],
        [0, 20],
      ]),
    );

    expect(made.mask?.length).toBe(200);
    expect(used()).toBe(200 * 4 + 20 * ROW_FIELDS * 4);
  });

  test('nunca cobra menos de lo que sigue vivo y lo devuelve todo al soltarlo', () => {
    const shapes = [
      first,
      second,
      rectangle(0, 0, 40, 40),
      rectangle(70, 70, 80, 80),
      polygon([
        [32, 1],
        [63, 32],
        [32, 63],
        [1, 32],
      ]),
    ];
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };
    type State = { clip: Clip | undefined; owned: boolean; scope: number };
    const budget = createClipBudget();
    const outer = openClipScope(budget);
    let state: State = { clip: undefined, owned: false, scope: 0 };
    const saved: State[] = [];
    const restore = () => {
      const previous = saved.pop();
      if (previous === undefined) return;
      closeClipScope(budget, previous.scope);
      state = previous;
    };

    for (let step = 0; step < 20_000; step++) {
      const choice = random(8);
      if (choice === 0 && saved.length < 6) {
        saved.push({ ...state, scope: openClipScope(budget) });
        state = { ...state, owned: false };
      } else if (choice <= 2) {
        restore();
      } else {
        const shape = shapes[random(shapes.length)] ?? first;
        const next = intersectPathClip(surface, state.clip, shape, 'nonzero', budget, state.owned);
        state = { ...state, clip: next.clip, owned: next.owned };
      }
      const clips = [state, ...saved].map((held) => held.clip);
      clips.push(budget.recent?.clip, budget.recent?.base);
      const live = new Set(clips.flatMap((held) => (held?.mask ? [held.mask] : [])));
      const bytes = [...live].reduce((total, mask) => total + mask.byteLength, 0);
      const used = MAX_CLIP_BUDGET_BYTES - budget.remainingMaskBytes;
      expect(used).toBeGreaterThanOrEqual(bytes);
      expect(used).toBeLessThanOrEqual(MAX_CLIP_BUDGET_BYTES);
    }
    while (saved.length > 0) restore();
    closeClipScope(budget, outer);
    forgetRecent(budget);

    expect(budget.remainingMaskBytes).toBe(MAX_CLIP_BUDGET_BYTES);
  });
});

describe('cobro del relleno aplazado', () => {
  const side = 1024;
  const red: Color = { red: 255, green: 0, blue: 0 };
  const green: Color = { red: 0, green: 255, blue: 0 };

  function flooded() {
    const surface = createSurface(side, side, WHITE);
    const cover = rectangle(0, 0, side, side);
    const clip = intersectPathClip(
      surface,
      undefined,
      polygon([
        [512, 1],
        [1023, 512],
        [512, 1023],
        [1, 512],
      ]),
      'nonzero',
    ).clip;
    if (!floodsClip(cover, clip)) throw new Error('El relleno debería cubrir el recorte');
    return { surface, clip, flood: createFlood(surface) };
  }

  test('interrumpido a mitad, cada fila queda con un color entero', () => {
    const { surface, clip, flood } = flooded();
    floodClip(flood, clip, red);
    const charges: number[] = [];

    expect(() =>
      floodClip(flood, clip, green, (units) => {
        charges.push(units);
        throw new Error('agotado');
      }),
    ).toThrow('agotado');
    settleFlood(flood);

    expect(charges[0]).toBeLessThan(2 * 65_536);
    for (let row = 4; row < side - 4; row += 1) {
      const middle = (row * side + side / 2) * 4;
      expect(surface.pixels[middle + 2]).toBe(0);
      expect((surface.pixels[middle] ?? 0) + (surface.pixels[middle + 1] ?? 0)).toBe(255);
    }
  });

  test('al volcarse se cobra por partes', () => {
    const { clip, flood } = flooded();
    floodClip(flood, clip, red);
    const charges: number[] = [];

    settleFlood(flood, (units) => charges.push(units));

    expect(charges.length).toBeGreaterThan(1);
    expect(Math.max(...charges)).toBeLessThan(2 * 65_536);
  });
});
