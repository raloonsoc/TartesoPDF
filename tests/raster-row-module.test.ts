import { describe, expect, test } from 'bun:test';
import type { RasterSoftMask } from '../src/raster/composite.ts';
import { fillPathWithSource } from '../src/raster/fill-source.ts';
import type { PixelSource } from '../src/raster/paint-source.ts';
import { type Path, PathVerb } from '../src/raster/path.ts';
import {
  createPageSurface,
  createTransparentSurface,
  type Surface,
} from '../src/raster/surface.ts';
import {
  compositeTransparencyLayer,
  createTransparencyBudget,
  type LayerCompositeOptions,
} from '../src/raster/transparency.ts';
import { createTileSource, createWindowSource } from '../src/render/tile-source.ts';

const PLAIN: LayerCompositeOptions = {
  isolated: true,
  opacity: 1,
  blendMode: 'normal',
  softMask: undefined,
  knockout: undefined,
  sourceShape: undefined,
  destinationShape: undefined,
};

function pixelAt(surface: Surface, x: number, y: number): number[] {
  const offset = (y * surface.width + x) * 4;
  return [...surface.pixels.subarray(offset, offset + 4)];
}

function pageOf(width: number, height: number, ...pixel: number[]): Surface {
  const surface = createPageSurface(width, height);
  for (let index = 0; index < width * height; index++) surface.pixels.set(pixel, index * 4);
  return surface;
}

function layerOf(width: number, ...pixels: number[][]): Surface {
  const surface = createTransparentSurface(width, pixels.length / width);
  surface.pixels.set(pixels.flat());
  return surface;
}

function compose(
  destination: Surface,
  layer: Surface,
  options: Partial<LayerCompositeOptions>,
  left = 0,
  top = 0,
): void {
  const budget = createTransparencyBudget();
  compositeTransparencyLayer(destination, left, top, layer, { ...PLAIN, ...options }, budget);
}

function rectangle(left: number, top: number, right: number, bottom: number): Path {
  const { move, line, close } = PathVerb;
  return {
    verbs: Uint8Array.of(move, line, line, line, close),
    points: Float64Array.of(left, top, right, top, right, bottom, left, bottom),
  };
}

describe('una capa sobre la página', () => {
  const red = [255, 0, 0, 255];
  const half = [0, 0, 255, 51];
  const nothing = [0, 0, 0, 0];

  test('aislada mezcla lo translúcido y deja lo que no pinta', () => {
    const page = pageOf(3, 1, 255, 255, 255, 255);
    compose(page, layerOf(3, red, half, nothing), {});

    expect(pixelAt(page, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(page, 1, 0)).toEqual([204, 204, 255, 255]);
    expect(pixelAt(page, 2, 0)).toEqual([255, 255, 255, 255]);
  });

  test('no aislada se acerca a la capa según la opacidad', () => {
    const page = pageOf(2, 1, 255, 255, 255, 255);
    const layer = layerOf(2, red, [255, 255, 255, 255]);
    compose(page, layer, { isolated: false, opacity: 0.4 });

    expect(pixelAt(page, 0, 0)).toEqual([255, 153, 153, 255]);
    expect(pixelAt(page, 1, 0)).toEqual([255, 255, 255, 255]);
  });

  test('no aislada sobre una página vacía conserva el color y reduce el alfa', () => {
    const page = createPageSurface(2, 1);
    compose(page, layerOf(2, red, nothing), { isolated: false, opacity: 0.2 });

    expect(pixelAt(page, 0, 0)).toEqual([255, 0, 0, 51]);
    expect(pixelAt(page, 1, 0)).toEqual([0, 0, 0, 0]);
  });

  test.each([true, false])(
    'la máscara suave vale fuera de sus límites (aislada: %p)',
    (isolated) => {
      const softMask: RasterSoftMask = {
        left: 1,
        top: 0,
        width: 1,
        height: 1,
        values: Float32Array.of(1),
        outside: 0.2,
      };
      const page = pageOf(3, 2, 255, 255, 255, 255);
      compose(page, layerOf(3, red, red, red, red, red, red), { isolated, softMask });

      expect(pixelAt(page, 0, 0)).toEqual([255, 204, 204, 255]);
      expect(pixelAt(page, 1, 0)).toEqual([255, 0, 0, 255]);
      expect(pixelAt(page, 1, 1)).toEqual([255, 204, 204, 255]);
    },
  );

  test('se recorta contra los bordes de la página', () => {
    const page = pageOf(2, 2, 255, 255, 255, 255);
    compose(page, layerOf(2, nothing, nothing, nothing, red), {}, -1, -1);

    expect(pixelAt(page, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(page, 1, 0)).toEqual([255, 255, 255, 255]);
    expect(pixelAt(page, 0, 1)).toEqual([255, 255, 255, 255]);
  });
});

describe('un relleno con patrón sobre la página', () => {
  const green = [0, 200, 0, 255];
  const blue = [0, 0, 200, 255];
  const grid = { originU: 0, originV: 0, xStep: 2, yStep: 1 };
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  function fill(page: Surface, path: Path, source: PixelSource): void {
    fillPathWithSource(page, path, 'nonzero', source);
  }

  test('repite el mosaico y respeta la cobertura del borde', () => {
    const page = pageOf(6, 1, 255, 255, 255, 255);
    const source = createTileSource(layerOf(2, green, blue), { ...grid, inverse: identity });
    fill(page, rectangle(0, 0, 4.5, 1), source);

    const row = [0, 1, 2, 3, 4, 5].map((x) => pixelAt(page, x, 0));
    expect(row.slice(0, 4)).toEqual([green, blue, green, blue]);
    expect(row[4]).toEqual([128, 228, 128, 255]);
    expect(row[5]).toEqual([255, 255, 255, 255]);
  });

  test('girado un cuarto de vuelta, el mosaico avanza por filas', () => {
    const page = pageOf(2, 4, 255, 255, 255, 255);
    const inverse = { a: 0, b: 1, c: 1, d: 0, e: 0, f: 0 };
    const source = createTileSource(layerOf(2, green, blue), { ...grid, inverse });
    fill(page, rectangle(0, 0, 2, 4), source);

    for (const x of [0, 1]) {
      expect([0, 1, 2, 3].map((y) => pixelAt(page, x, y))).toEqual([green, blue, green, blue]);
    }
  });

  test('una ventana solo pinta dentro de sus límites', () => {
    const page = pageOf(4, 2, 255, 255, 255, 255);
    const window = { left: 1, top: 0, right: 3, bottom: 1 };
    fill(page, rectangle(0, 0, 4, 2), createWindowSource(layerOf(2, green, blue), window));

    const white = [255, 255, 255, 255];
    expect([0, 1, 2, 3].map((x) => pixelAt(page, x, 0))).toEqual([white, green, blue, white]);
    expect(pixelAt(page, 1, 1)).toEqual(white);
  });

  test.each(['sample', 'sampleSpan'])('un degradado leído con %s mezcla su alfa', (method) => {
    const sample: PixelSource['sample'] = (x, _y, out) => {
      out.set([1, 0, 0, x < 1 ? 1 : 0.2]);
    };
    const source: PixelSource =
      method === 'sample'
        ? { sample }
        : {
            sample,
            sampleSpan(points, count, out) {
              for (let index = 0; index < count; index++) {
                sample(points[2 * index] ?? 0, 0, out.subarray(4 * index, 4 * index + 4));
              }
            },
          };
    const page = pageOf(3, 1, 255, 255, 255, 255);
    fill(page, rectangle(0, 0, 2, 1), source);

    expect(pixelAt(page, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(page, 1, 0)).toEqual([255, 204, 204, 255]);
    expect(pixelAt(page, 2, 0)).toEqual([255, 255, 255, 255]);
  });
});

test('lo que dejó una capa anterior no toca los píxeles que el recorte excluye', () => {
  const page = pageOf(8, 32, 0, 0, 255, 255);
  compose(page, layerOf(1, [255, 255, 255, 255]), {});
  const mask = new Float32Array(8 * 32);
  for (let row = 0; row < 32; row++) mask.fill(row === 31 ? 1 : 0, row * 8, row * 8 + 4);
  const clip = {
    left: 0,
    top: 0,
    right: 8,
    bottom: 32,
    maskLeft: 0,
    maskTop: 0,
    maskWidth: 8,
    maskRepeats: 0,
    mask,
  };
  const red: PixelSource = { sample: (_x, _y, sample) => sample.set([1, 0, 0, 1]) };
  fillPathWithSource(page, rectangle(0, 0, 8, 32), 'nonzero', red, clip);

  expect(pixelAt(page, 4, 0)).toEqual([0, 0, 255, 255]);
  expect(pixelAt(page, 7, 31)).toEqual([0, 0, 255, 255]);
  expect(pixelAt(page, 0, 31)).toEqual([255, 0, 0, 255]);
});
