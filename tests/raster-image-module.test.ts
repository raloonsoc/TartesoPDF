import { describe, expect, test } from 'bun:test';
import { intersectPathClip } from '../src/raster/clip.ts';
import type { Clip } from '../src/raster/clip-region.ts';
import type { PaintOptions } from '../src/raster/composite.ts';
import { drawImage, type RasterImage, type RasterMatrix } from '../src/raster/draw-image.ts';
import type { StencilInk } from '../src/raster/image-draw-pixels.ts';
import type { ImageFormat } from '../src/raster/image-draw-types.ts';
import { compositeOverPaper } from '../src/raster/paper.ts';
import { PathVerb } from '../src/raster/path.ts';
import { RasterError } from '../src/raster/raster-error.ts';
import { createPageSurface, type Surface } from '../src/raster/surface.ts';

const MAX_MODULE_WIDTH = 200_000;

function imageOf(width: number, format: ImageFormat, ...lines: number[][]): RasterImage {
  return {
    width,
    height: lines.length,
    format,
    rows: () => lines.map((line) => Uint8Array.from(line)).values(),
  };
}

function scale(a: number, d: number, e = 0, f = 0): RasterMatrix {
  return { a, b: 0, c: 0, d, e, f };
}

function draw(
  surface: Surface,
  image: RasterImage,
  matrix: RasterMatrix,
  options: { clip?: Clip; paint?: PaintOptions; ink?: StencilInk } = {},
): void {
  drawImage(surface, image, matrix, undefined, options.clip, options.paint, options.ink);
}

function pixelAt(surface: Surface, x: number, y: number): number[] {
  const offset = (y * surface.width + x) * 4;
  return [...surface.pixels.subarray(offset, offset + 4)];
}

function whitePage(width: number, height: number): Surface {
  const surface = createPageSurface(width, height);
  surface.pixels.fill(255);
  return surface;
}

describe('imágenes rectas sobre la superficie de la página', () => {
  const red = [200, 0, 0];
  const blue = [0, 0, 100];

  test('al ampliar, el píxel que cae entre dos muestras las promedia', () => {
    const surface = createPageSurface(3, 1);
    draw(surface, imageOf(2, 'rgb', [...red, ...blue]), scale(1.5, 1));

    expect(pixelAt(surface, 0, 0)).toEqual([200, 0, 0, 255]);
    expect(pixelAt(surface, 1, 0)).toEqual([100, 0, 50, 255]);
    expect(pixelAt(surface, 2, 0)).toEqual([0, 0, 100, 255]);
  });

  test('al reducir, cada píxel es la media de las muestras que cubre', () => {
    const surface = createPageSurface(1, 1);
    const image = imageOf(
      4,
      'rgb',
      [...red, ...red, ...blue, ...blue],
      [...red, ...red, ...red, ...red],
    );
    draw(surface, image, scale(0.25, 0.5));

    expect(pixelAt(surface, 0, 0)).toEqual([150, 0, 25, 255]);
  });

  test('un borde a medio píxel cubre la mitad del fondo', () => {
    const surface = whitePage(3, 2);
    draw(surface, imageOf(1, 'rgb', [55, 55, 55]), scale(1.5, 1.5));

    expect(pixelAt(surface, 0, 0)).toEqual([55, 55, 55, 255]);
    expect(pixelAt(surface, 1, 0)).toEqual([155, 155, 155, 255]);
    expect(pixelAt(surface, 1, 1)).toEqual([205, 205, 205, 255]);
    expect(pixelAt(surface, 2, 0)).toEqual([255, 255, 255, 255]);
  });

  test('una imagen volteada invierte el orden de sus muestras', () => {
    const surface = createPageSurface(2, 2);
    const image = imageOf(2, 'rgb', [...red, ...blue], [...blue, ...blue]);
    draw(surface, image, scale(-1, -1, 2, 2));

    expect(pixelAt(surface, 1, 1)).toEqual([200, 0, 0, 255]);
    expect(pixelAt(surface, 0, 1)).toEqual([0, 0, 100, 255]);
    expect(pixelAt(surface, 1, 0)).toEqual([0, 0, 100, 255]);
  });

  test('girada un cuarto de vuelta, las filas de la imagen son columnas', () => {
    const surface = createPageSurface(2, 2);
    const image = imageOf(2, 'rgb', [...red, ...blue], [...blue, ...blue]);
    draw(surface, image, { a: 0, b: 1, c: 1, d: 0, e: 0, f: 0 });

    expect(pixelAt(surface, 0, 0)).toEqual([200, 0, 0, 255]);
    expect(pixelAt(surface, 0, 1)).toEqual([0, 0, 100, 255]);
    expect(pixelAt(surface, 1, 0)).toEqual([0, 0, 100, 255]);
  });

  test('el color premultiplicado se recupera y su alfa mezcla con el fondo', () => {
    const premultiplied = imageOf(1, 'rgba-premultiplied', [51, 0, 0, 51]);
    const empty = createPageSurface(1, 1);
    const page = whitePage(1, 1);
    draw(empty, premultiplied, scale(1, 1));
    draw(page, premultiplied, scale(1, 1));

    expect(pixelAt(empty, 0, 0)).toEqual([255, 0, 0, 51]);
    expect(pixelAt(page, 0, 0)).toEqual([255, 204, 204, 255]);
  });

  test('una máscara de imagen pinta su tinta con la opacidad pedida', () => {
    const surface = whitePage(2, 1);
    const ink: StencilInk = { kind: 'color', color: { red: 55, green: 155, blue: 255 } };
    const paint: PaintOptions = {
      opacity: 0.5,
      blendMode: 'normal',
      softMask: undefined,
      knockout: undefined,
    };
    draw(surface, imageOf(2, 'stencil', [255, 0]), scale(1, 1), { ink, paint });

    expect(pixelAt(surface, 0, 0)).toEqual([155, 205, 255, 255]);
    expect(pixelAt(surface, 1, 0)).toEqual([255, 255, 255, 255]);
  });

  test.each([
    ['derecha', scale(4, 4)],
    ['girada', { a: 0, b: 4, c: 4, d: 0, e: 0, f: 0 }],
  ])('un recorte rectangular con bordes a medio píxel se aplica a la imagen %s', (_, matrix) => {
    const surface = whitePage(4, 4);
    const path = {
      verbs: Uint8Array.of(
        PathVerb.move,
        PathVerb.line,
        PathVerb.line,
        PathVerb.line,
        PathVerb.close,
      ),
      points: Float64Array.of(0.5, 1, 3, 1, 3, 2.5, 0.5, 2.5),
    };
    const { clip } = intersectPathClip(surface, undefined, path, 'nonzero');
    draw(surface, imageOf(1, 'rgb', [55, 55, 55]), matrix, { clip });

    const column = (x: number) => [0, 1, 2, 3].map((y) => pixelAt(surface, x, y)[0]);
    expect(column(0)).toEqual([255, 155, 205, 255]);
    expect(column(1)).toEqual([255, 55, 155, 255]);
    expect(column(2)).toEqual([255, 55, 155, 255]);
    expect(column(3)).toEqual([255, 255, 255, 255]);
  });

  test('cada franja pinta solo sus filas', () => {
    const surface = { ...createPageSurface(1, 32), stripes: { index: 1, count: 2, offset: 0 } };
    draw(surface, imageOf(1, 'rgb', [9, 9, 9]), scale(1, 32));

    expect(pixelAt(surface, 0, 15)).toEqual([0, 0, 0, 0]);
    expect(pixelAt(surface, 0, 16)).toEqual([9, 9, 9, 255]);
  });

  test('una fila más corta de lo declarado lanza RasterError', () => {
    const surface = createPageSurface(1, 1);
    expect(() => draw(surface, imageOf(2, 'rgb', [1, 2, 3]), scale(0.5, 1))).toThrow(RasterError);
  });

  test('una imagen demasiado ancha para el módulo se dibuja igual', () => {
    const surface = createPageSurface(2, 1);
    const half = MAX_MODULE_WIDTH / 2;
    const line = [...new Array(half * 3).fill(10), ...new Array(half * 3).fill(30)];
    draw(surface, imageOf(MAX_MODULE_WIDTH, 'rgb', line), scale(2 / MAX_MODULE_WIDTH, 1));

    expect(pixelAt(surface, 0, 0)).toEqual([10, 10, 10, 255]);
    expect(pixelAt(surface, 1, 0)).toEqual([30, 30, 30, 255]);
  });
});

test('el papel rellena lo vacío, respeta lo opaco y se mezcla con lo translúcido', () => {
  const surface = createPageSurface(6, 1);
  surface.pixels.set([10, 20, 30, 255], 4);
  surface.pixels.set([100, 0, 50, 51], 5 * 4);
  compositeOverPaper(surface, { red: 200, green: 100, blue: 50 });

  expect(pixelAt(surface, 0, 0)).toEqual([200, 100, 50, 255]);
  expect(pixelAt(surface, 1, 0)).toEqual([10, 20, 30, 255]);
  expect(pixelAt(surface, 5, 0)).toEqual([180, 80, 50, 255]);
});

test('el papel solo se compone en las filas de su franja', () => {
  const surface = { ...createPageSurface(1, 32), stripes: { index: 0, count: 2, offset: 0 } };
  compositeOverPaper(surface, { red: 1, green: 2, blue: 3 });

  expect(pixelAt(surface, 0, 0)).toEqual([1, 2, 3, 255]);
  expect(pixelAt(surface, 0, 16)).toEqual([0, 0, 0, 0]);
});
