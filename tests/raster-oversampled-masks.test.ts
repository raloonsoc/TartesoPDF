import { describe, expect, test } from 'bun:test';
import type { Clip } from '../src/raster/clip-region.ts';
import { drawImage, type RasterImage, type RasterMatrix } from '../src/raster/draw-image.ts';
import { createSurface, type Surface } from '../src/raster/surface.ts';
import { workLimit } from './work-limit.ts';

const WHITE = { red: 255, green: 255, blue: 255 };
const BLACK = { red: 0, green: 0, blue: 0 };
const INK = { kind: 'color', color: BLACK } as const;
const SIDE = 1024;
const SURFACE_SIDE = 40;
const PADDING = 16;
const SKEWED: RasterMatrix = { a: 32 / SIDE, b: 0, c: -1 / SIDE, d: 32 / SIDE, e: 1, f: 0 };

type Plane = NonNullable<RasterImage['coverage']>;

type PlaneOptions = {
  readonly width: number;
  readonly height: number;
  readonly channels: 1 | 3;
  readonly padding?: number;
  readonly sample: (x: number, y: number, channel: number) => number;
};

type CountedPlane = { readonly plane: Plane; readonly reads: () => number };

function counted({ width, height, channels, padding = 0, sample }: PlaneOptions): CountedPlane {
  let reads = 0;
  const stored = width + padding;
  const row = (y: number): Uint8Array => {
    const data = new Uint8Array(stored * channels);
    for (let x = 0; x < stored; x++) {
      for (let channel = 0; channel < channels; channel++) {
        data[x * channels + channel] = sample(x, y, channel);
      }
    }
    return data;
  };
  const plane: Plane = {
    width: stored,
    height,
    extent: padding === 0 ? undefined : { left: 0, top: 0, width, height },
    *rows() {
      reads += 1;
      for (let y = 0; y < height; y++) yield row(y);
    },
  };
  return { plane, reads: () => reads };
}

function redAndBlackColumns(padding = 0): CountedPlane {
  return counted({
    width: SIDE,
    height: SIDE,
    channels: 3,
    padding,
    sample: (x, _y, channel) => {
      if (x >= SIDE) return channel === 1 ? 255 : 0;
      return channel === 0 && x % 2 === 0 ? 255 : 0;
    },
  });
}

function hidingRedColumns(width: number, height: number, padding = 0): CountedPlane {
  return counted({
    width,
    height,
    channels: 1,
    padding,
    sample: (x) => (x < width && Math.floor((x * SIDE) / width) % 2 === 1 ? 255 : 0),
  });
}

function pixelAt(surface: Surface, x: number, y: number): number[] {
  const start = (y * surface.width + x) * 4;
  return [...surface.pixels.subarray(start, start + 3)];
}

function expectGray(actual: readonly number[], gray: number): void {
  for (const value of actual) expect(Math.abs(value - gray)).toBeLessThanOrEqual(1);
}

describe('imágenes muy reducidas con máscara', () => {
  test.each([
    ['menor que la imagen', SIDE, SIDE / 2, 0],
    ['mayor que la imagen', SIDE * 2, SIDE, 0],
    ['del tamaño de la imagen', SIDE, SIDE, 0],
    ['con relleno fuera de su extensión', SIDE, SIDE, PADDING],
  ])('no mezclan los colores que oculta una máscara %s', (_name, width, height, padding) => {
    const image: RasterImage = {
      ...redAndBlackColumns(padding).plane,
      coverage: hidingRedColumns(width, height, padding).plane,
    };
    const surface = createSurface(SURFACE_SIDE, SURFACE_SIDE, WHITE);

    drawImage(surface, image, SKEWED);

    expectGray(pixelAt(surface, 17, 16), 128);
  });

  test('no pintan donde la máscara de imagen y su cobertura no coinciden', () => {
    const stencil = counted({
      width: SIDE,
      height: SIDE,
      channels: 1,
      sample: (x) => (x % 2 === 0 ? 255 : 0),
    });
    const image: RasterImage = {
      ...stencil.plane,
      format: 'stencil',
      coverage: hidingRedColumns(SIDE, SIDE / 2).plane,
    };
    const surface = createSurface(SURFACE_SIDE, SURFACE_SIDE, WHITE);

    drawImage(surface, image, SKEWED, undefined, undefined, undefined, INK);

    expectGray(pixelAt(surface, 17, 16), 255);
  });

  test('conservan los bordes de una máscara mucho más pequeña que la imagen', () => {
    const black = counted({ width: SIDE, height: SIDE, channels: 3, sample: () => 0 });
    const mask = counted({
      width: 3,
      height: 3,
      channels: 1,
      sample: (x) => (x === 0 ? 0 : 255),
    });
    const image: RasterImage = { ...black.plane, coverage: mask.plane };
    const surface = createSurface(SURFACE_SIDE, SURFACE_SIDE, WHITE);

    drawImage(surface, image, { a: 32 / SIDE, b: 0, c: 1e-6, d: 32 / SIDE, e: 0.3, f: 0 });

    expectGray(pixelAt(surface, 10, 16), 247);
    expectGray(pixelAt(surface, 11, 16), 0);
  });

  test('repetidas al mismo tamaño se leen una sola vez', () => {
    const colors = redAndBlackColumns();
    const mask = hidingRedColumns(SIDE, SIDE / 2);
    const image: RasterImage = { ...colors.plane, coverage: mask.plane };
    const surface = createSurface(SURFACE_SIDE * 2, SURFACE_SIDE, WHITE);

    for (const shift of [0, SURFACE_SIDE]) {
      drawImage(surface, image, { ...SKEWED, e: SKEWED.e + shift });
    }

    expect([colors.reads(), mask.reads()]).toEqual([1, 1]);
    expectGray(pixelAt(surface, SURFACE_SIDE + 17, 16), 128);
  });
});

const OUTSIDE_CLIP: Clip = {
  left: 0,
  top: 0,
  right: 8,
  bottom: 8,
  maskLeft: 0,
  maskTop: 0,
  maskWidth: 0,
  maskRepeats: 0,
  mask: undefined,
};
const EMPTY_MASK: Clip = {
  ...OUTSIDE_CLIP,
  right: SURFACE_SIDE,
  bottom: SURFACE_SIDE,
  maskWidth: SURFACE_SIDE,
  maskRepeats: 0,
  mask: new Float32Array(SURFACE_SIDE * SURFACE_SIDE),
};
const PLACED: RasterMatrix = { a: 1 / 32, b: 0, c: 1 / SIDE, d: 1 / 32, e: 0, f: 0 };

describe('imágenes muy reducidas invisibles', () => {
  test.each([
    ['fuera de la superficie', { ...PLACED, e: 100 }, undefined, 0],
    ['fuera del recorte', { ...PLACED, e: 16, f: 4 }, OUTSIDE_CLIP, 0],
    ['bajo un recorte vacío', PLACED, EMPTY_MASK, 0],
    ['con la superficie en una esquina que no tocan', turned(), undefined, 0],
    ['con solo el relleno de su extensión a la vista', { ...PLACED, e: -33 }, undefined, SIDE],
  ])('no leen ni cobran trabajo %s', (_name, matrix, clip, padding) => {
    const colors = redAndBlackColumns(padding);
    const mask = hidingRedColumns(SIDE, SIDE / 2, padding);
    for (const coverage of [undefined, mask.plane]) {
      const surface = createSurface(SURFACE_SIDE, SURFACE_SIDE, WHITE);

      drawImage(surface, { ...colors.plane, coverage }, matrix, workLimit(0), clip);

      expect(surface.pixels.every((value) => value === 255)).toBe(true);
    }
    expect([colors.reads(), mask.reads()]).toEqual([0, 0]);
  });

  test('con una cobertura de dimensiones no válidas fallan sin leer nada', () => {
    const colors = redAndBlackColumns();
    const mask = hidingRedColumns(SIDE, SIDE);
    const image: RasterImage = {
      ...colors.plane,
      coverage: { ...mask.plane, width: SIDE + 0.5 },
    };
    const surface = createSurface(SURFACE_SIDE, SURFACE_SIDE, WHITE);

    expect(() => drawImage(surface, image, SKEWED)).toThrow('dimensiones no válidas');

    expect([colors.reads(), mask.reads()]).toEqual([0, 0]);
  });
});

function turned(): RasterMatrix {
  const scale = 32 / SIDE / Math.SQRT2;
  return { a: scale, b: scale, c: -scale, d: scale, e: -10, f: -40 };
}

describe('reducir una imagen girada', () => {
  test('cobra el trabajo de cruzar una imagen ancha con una máscara alta', () => {
    const width = 4096;
    const height = 256;
    const image = counted({ width, height, channels: 3, sample: () => 0 });
    const mask = counted({ width: 1, height: width, channels: 1, sample: () => 255 });
    let spent = 0;
    const charge = (work: number): void => {
      spent += work;
    };
    const matrix = { a: 1 / width, b: 0, c: 1e-6, d: 1 / height, e: 0, f: 0 };
    drawImage(createSurface(4, 4, WHITE), { ...image.plane, coverage: mask.plane }, matrix, charge);
    expect(spent).toBeGreaterThanOrEqual(width * width);
  });

  test('no mezcla las muestras que quedan fuera de la extensión visible', () => {
    const shown = SIDE - 1;
    const { plane } = counted({
      width: shown,
      height: SIDE,
      channels: 3,
      padding: 1,
      sample: (x) => (x < shown ? 0 : 255),
    });
    const surface = createSurface(4, 4, BLACK);
    drawImage(surface, plane, { a: 1 / 8, b: 0, c: 1e-6, d: 1 / 8, e: 1 - shown / 8, f: 0 });
    expect(pixelAt(surface, 0, 1).slice(0, 3)).toEqual([0, 0, 0]);
  });

  test('cierra la lectura del color si la máscara no puede abrirse', () => {
    let closed = 0;
    const rows = (): Iterator<Uint8Array> => ({
      next: () => ({ done: false, value: new Uint8Array(SIDE * 3) }),
      return: () => {
        closed += 1;
        return { done: true, value: undefined };
      },
    });
    const coverage: Plane = {
      width: SIDE,
      height: SIDE,
      rows: () => {
        throw new Error('máscara ilegible');
      },
    };
    const image: RasterImage = { width: SIDE, height: SIDE, rows, coverage };
    const surface = createSurface(SURFACE_SIDE, SURFACE_SIDE, WHITE);
    expect(() => drawImage(surface, image, SKEWED)).toThrow('máscara ilegible');
    expect(closed).toBe(1);
  });
});
