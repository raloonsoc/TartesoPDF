import { describe, expect, test } from 'bun:test';
import { createClipBudget, intersectPathClip, MAX_CLIP_BUDGET_WORK } from '../src/raster/clip.ts';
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

describe('Recortes en raster', () => {
  test('un rectángulo alineado con los píxeles usa solo límites, sin máscara', () => {
    const surface = createSurface(10, 10, WHITE);
    const clip = intersectPathClip(surface, undefined, rectangle(2, 3, 7, 8), 'nonzero');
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
    let clip = intersectPathClip(surface, undefined, rectangle(0, 0, 5.5, 10), 'nonzero');
    clip = intersectPathClip(surface, clip, rectangle(0, 0, 10, 5.5), 'nonzero');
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
    const fractional = intersectPathClip(surface, undefined, rectangle(0, 0, 5.5, 10), 'nonzero');
    const cropped = intersectPathClip(surface, fractional, rectangle(0, 0, 3, 10), 'nonzero');
    expect(cropped.mask).toBe(fractional.mask);
    expect([cropped.left, cropped.top, cropped.right, cropped.bottom]).toEqual([0, 0, 3, 10]);
    const contained = intersectPathClip(surface, cropped, rectangle(-5, -5, 20, 20), 'nonzero');
    expect(contained).toBe(cropped);
  });

  test('un recorte general fraccionario multiplica la máscara anterior', () => {
    const surface = createSurface(10, 10, WHITE);
    const first = intersectPathClip(surface, undefined, rectangle(0, 0, 5.5, 10), 'nonzero');
    const triangle = polygon([
      [0, 0],
      [10, 0],
      [0, 10],
    ]);
    const clip = intersectPathClip(surface, first, triangle, 'nonzero');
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
    const nonzeroClip = intersectPathClip(
      nonzeroSurface,
      undefined,
      polygon(rings[0], rings[1]),
      'nonzero',
    );
    fillPath(nonzeroSurface, rectangle(0, 0, 10, 10), 'nonzero', BLACK, nonzeroClip);
    expect(redAt(nonzeroSurface, 5, 5)).toBe(0);

    const evenOddSurface = createSurface(10, 10, WHITE);
    const evenOddClip = intersectPathClip(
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
      intersectPathClip(surface, undefined, emptyPath, 'nonzero'),
      intersectPathClip(surface, undefined, rectangle(2, 2, 2, 8), 'nonzero'),
      intersectPathClip(surface, undefined, rectangle(20, 20, 30, 30), 'nonzero'),
    ];
    const first = intersectPathClip(surface, undefined, rectangle(0, 0, 4, 4), 'nonzero');
    cases.push(intersectPathClip(surface, first, rectangle(6, 6, 10, 10), 'nonzero'));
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
    const clip = intersectPathClip(surface, undefined, rectangle(0, 0, 5, 10), 'nonzero');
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
    const alignedClip = intersectPathClip(
      alignedSurface,
      undefined,
      rectangle(0, 0, 5, 10),
      'nonzero',
    );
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
    const rotatedClip = intersectPathClip(
      rotatedSurface,
      undefined,
      rectangle(0, 0, 5, 10),
      'nonzero',
    );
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
    const clip = intersectPathClip(surface, undefined, rectangle(0, 0, 5.5, 10), 'nonzero');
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
    const clip = intersectPathClip(surface, undefined, rectangle(0, 0, 1, 2), 'nonzero');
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
      expect(() => intersectPathClip(surface, undefined, curve, 'nonzero', budget)).toThrow(
        RasterError,
      );
    }
  });

  test('el tope por recorte incluye los segmentos generados sin presupuesto de página', () => {
    const surface = createSurface(10, 10, WHITE);
    const verbs = new Uint8Array(501).fill(PathVerb.quadratic);
    verbs[0] = PathVerb.move;
    const points = new Float64Array(2002);
    points[1] = -1;
    for (let i = 3; i < points.length; i += 4) {
      points[i] = -100000;
      points[i + 2] = -1;
    }
    expect(() => intersectPathClip(surface, undefined, { verbs, points }, 'nonzero')).toThrow(
      'segmentos',
    );
  });

  test('un rectángulo también respeta el presupuesto de trabajo antes de reconocerlo', () => {
    const budget = createClipBudget();
    budget.remainingWork = 1;
    const surface = createSurface(10, 10, WHITE);
    expect(() =>
      intersectPathClip(surface, undefined, rectangle(0, 0, 8, 8), 'nonzero', budget),
    ).toThrow(RasterError);
  });

  test('el presupuesto de memoria y trabajo de recortes corta antes de reservar', () => {
    const surface = createSurface(10, 10, WHITE);
    const triangle = polygon([
      [1, 1],
      [9, 1],
      [5, 9],
    ]);
    const noBytes = { remainingMaskBytes: 0, remainingWork: MAX_CLIP_BUDGET_WORK };
    expect(() => intersectPathClip(surface, undefined, triangle, 'nonzero', noBytes)).toThrow(
      RasterError,
    );
    const noWork = createClipBudget();
    noWork.remainingWork = 1;
    expect(() => intersectPathClip(surface, undefined, triangle, 'nonzero', noWork)).toThrow(
      RasterError,
    );
  });
});
