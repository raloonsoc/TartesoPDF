import { PdfError } from '../cos/pdf-error.ts';
import type { Color, DrawTarget, PaintSource, TilingPaintSource } from '../content/draw-target.ts';
import { interpretTilingPattern } from '../content/interpreter.ts';
import { invert, type Matrix } from '../content/matrix.ts';
import { sampleShading } from '../content/shading.ts';
import type { WorkCharge } from '../raster/coverage.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import { createTransparentSurface, type Surface } from '../raster/surface.ts';

const MAX_PATTERN_TILE_DIMENSION = 2048;
const MAX_PATTERN_TILE_PIXELS = 1 << 20;
const MAX_PATTERN_CACHE_PIXELS = 4 * 1024 * 1024;
const PATTERN_CELL_WORK = 1024;
const WINDOW_PIXEL_WORK = 4;
const CHANNELS = 4;
const MAX_CHANNEL = 255;

export type Region = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export type PaintSourceCache = {
  readonly tiles: WeakMap<object, Map<string, Surface>>;
  readonly resourceIds: WeakMap<object, number>;
  nextResourceId: number;
  cachedPixels: number;
};

export function createPaintSourceCache(): PaintSourceCache {
  return { tiles: new WeakMap(), resourceIds: new WeakMap(), nextResourceId: 1, cachedPixels: 0 };
}

export function createPixelSource(
  source: PaintSource,
  originX: number,
  originY: number,
  cache: PaintSourceCache,
  createTileTarget: (surface: Surface) => DrawTarget,
  region: () => Region,
  charge: WorkCharge,
): PixelSource {
  const localMatrix = translateSourceMatrix(source.matrix, originX, originY);
  if (source.kind === 'shading') {
    return createShadingPixelSource(source.shading, source.allowBackground, localMatrix);
  }
  return createTilingPixelSource(source, localMatrix, cache, createTileTarget, region, charge);
}

function createShadingPixelSource(
  shading: Extract<PaintSource, { readonly kind: 'shading' }>['shading'],
  allowBackground: boolean,
  localMatrix: Matrix,
): PixelSource {
  const inverse = invert(localMatrix);
  if (inverse === undefined) {
    throw new PdfError('La matriz de un sombreado es singular');
  }
  return {
    sample(x, y, out) {
      const u = inverse.a * x + inverse.c * y + inverse.e;
      const v = inverse.b * x + inverse.d * y + inverse.f;
      sampleShading(shading, u, v, out, allowBackground);
    },
  };
}

function createTilingPixelSource(
  source: TilingPaintSource,
  localMatrix: Matrix,
  cache: PaintSourceCache,
  createTileTarget: (surface: Surface) => DrawTarget,
  region: () => Region,
  charge: WorkCharge,
): PixelSource {
  const pattern = source.pattern;
  const inverse = invert(localMatrix);
  if (inverse === undefined) {
    throw new PdfError('La matriz de un patrón es singular');
  }
  const scaleX = Math.hypot(localMatrix.a, localMatrix.b);
  const scaleY = Math.hypot(localMatrix.c, localMatrix.d);
  if (!(scaleX > 0) || !(scaleY > 0) || !Number.isFinite(scaleX) || !Number.isFinite(scaleY)) {
    throw new PdfError('La matriz de un patrón no es válida');
  }
  const width = tileDimension(pattern.xStep * scaleX);
  const height = tileDimension(pattern.yStep * scaleY);
  const pixels = width * height;
  const resources = pattern.resources ?? pattern.runtime.fallbackResources;
  const resourceKey = resources === undefined ? 0 : resourceId(cache, resources);
  const key = tileKey(width, height, source.baseColor, resourceKey);
  let tiles = cache.tiles.get(pattern.object);
  let surface = tiles?.get(key);
  const fitsTile =
    width <= MAX_PATTERN_TILE_DIMENSION &&
    height <= MAX_PATTERN_TILE_DIMENSION &&
    pixels <= MAX_PATTERN_TILE_PIXELS;
  if (
    surface === undefined &&
    !(fitsTile && cache.cachedPixels + pixels <= MAX_PATTERN_CACHE_PIXELS)
  ) {
    const window = region();
    return createWindowPixelSource(source, localMatrix, inverse, window, createTileTarget, charge);
  }
  if (surface === undefined) {
    surface = createTransparentSurface(width, height);
    cache.cachedPixels += pixels;
    const originU = pattern.bbox.left;
    const originV = pattern.bbox.bottom;
    const stepScaleX = width / pattern.xStep;
    const stepScaleY = height / pattern.yStep;
    const tileMatrix: Matrix = {
      a: stepScaleX,
      b: 0,
      c: 0,
      d: -stepScaleY,
      e: -originU * stepScaleX,
      f: (originV + pattern.yStep) * stepScaleY,
    };
    interpretTilingPattern(pattern, createTileTarget(surface), tileMatrix, source.baseColor);
    if (tiles === undefined) {
      tiles = new Map();
      cache.tiles.set(pattern.object, tiles);
    }
    tiles.set(key, surface);
  }
  const tileSurface = surface;
  const tileScaleX = width / pattern.xStep;
  const tileScaleY = height / pattern.yStep;
  const xStep = pattern.xStep;
  const yStep = pattern.yStep;
  const originU = pattern.bbox.left;
  const originV = pattern.bbox.bottom;
  return {
    sample(x, y, out) {
      const u = inverse.a * x + inverse.c * y + inverse.e;
      const v = inverse.b * x + inverse.d * y + inverse.f;
      const relativeU = u - originU;
      const cellU = relativeU - Math.floor(relativeU / xStep) * xStep;
      const relativeV = v - originV;
      const cellV = relativeV - Math.floor(relativeV / yStep) * yStep;
      let tileX = Math.floor(cellU * tileScaleX);
      if (tileX < 0) tileX = 0;
      else if (tileX >= width) tileX = width - 1;
      let tileY = Math.floor((yStep - cellV) * tileScaleY);
      if (tileY < 0) tileY = 0;
      else if (tileY >= height) tileY = height - 1;
      const offset = (tileY * width + tileX) * 4;
      const pixels = tileSurface.pixels;
      out[0] = (pixels[offset] ?? 0) / 255;
      out[1] = (pixels[offset + 1] ?? 0) / 255;
      out[2] = (pixels[offset + 2] ?? 0) / 255;
      out[3] = (pixels[offset + 3] ?? 0) / 255;
    },
  };
}

function createWindowPixelSource(
  source: TilingPaintSource,
  localMatrix: Matrix,
  inverse: Matrix,
  window: Region,
  createTileTarget: (surface: Surface) => DrawTarget,
  charge: WorkCharge,
): PixelSource {
  const width = window.right - window.left;
  const height = window.bottom - window.top;
  if (!(width > 0) || !(height > 0)) {
    return {
      sample(_x, _y, out) {
        out.fill(0);
      },
    };
  }
  charge(width * height * WINDOW_PIXEL_WORK);
  const surface = createTransparentSurface(width, height);
  paintPatternCells(source, localMatrix, inverse, window, createTileTarget(surface), charge);
  const pixels = surface.pixels;
  return {
    sample(x, y, out) {
      const column = Math.floor(x) - window.left;
      const row = Math.floor(y) - window.top;
      if (column < 0 || row < 0 || column >= width || row >= height) {
        out.fill(0);
        return;
      }
      const offset = (row * width + column) * CHANNELS;
      out[0] = (pixels[offset] ?? 0) / MAX_CHANNEL;
      out[1] = (pixels[offset + 1] ?? 0) / MAX_CHANNEL;
      out[2] = (pixels[offset + 2] ?? 0) / MAX_CHANNEL;
      out[3] = (pixels[offset + 3] ?? 0) / MAX_CHANNEL;
    },
  };
}

function paintPatternCells(
  source: TilingPaintSource,
  localMatrix: Matrix,
  inverse: Matrix,
  window: Region,
  target: DrawTarget,
  charge: WorkCharge,
): void {
  const { pattern, baseColor } = source;
  const { bbox, xStep, yStep } = pattern;
  let minU = Number.POSITIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  for (const x of [window.left, window.right]) {
    for (const y of [window.top, window.bottom]) {
      const u = inverse.a * x + inverse.c * y + inverse.e;
      const v = inverse.b * x + inverse.d * y + inverse.f;
      minU = Math.min(minU, u);
      minV = Math.min(minV, v);
      maxU = Math.max(maxU, u);
      maxV = Math.max(maxV, v);
    }
  }
  const firstColumn = Math.floor((minU - bbox.right) / xStep) + 1;
  const lastColumn = Math.ceil((maxU - bbox.left) / xStep) - 1;
  const firstRow = Math.floor((minV - bbox.top) / yStep) + 1;
  const lastRow = Math.ceil((maxV - bbox.bottom) / yStep) - 1;
  for (let row = firstRow; row <= lastRow; row++) {
    for (let column = firstColumn; column <= lastColumn; column++) {
      charge(PATTERN_CELL_WORK);
      const u = column * xStep;
      const v = row * yStep;
      const cellMatrix: Matrix = {
        a: localMatrix.a,
        b: localMatrix.b,
        c: localMatrix.c,
        d: localMatrix.d,
        e: localMatrix.a * u + localMatrix.c * v + localMatrix.e - window.left,
        f: localMatrix.b * u + localMatrix.d * v + localMatrix.f - window.top,
      };
      interpretTilingPattern(pattern, target, cellMatrix, baseColor);
    }
  }
}

function tileDimension(extent: number): number {
  if (!Number.isFinite(extent) || !(extent > 0)) {
    throw new PdfError('El tamaño del mosaico de un patrón no es válido');
  }
  return Math.max(1, Math.ceil(extent - 1e-9));
}

function tileKey(
  width: number,
  height: number,
  color: Color | undefined,
  resourceKey: number,
): string {
  const colorKey = color === undefined ? '-' : `${color.red},${color.green},${color.blue}`;
  return `${width},${height}|${colorKey}|${resourceKey}`;
}

function resourceId(cache: PaintSourceCache, resources: object): number {
  const existing = cache.resourceIds.get(resources);
  if (existing !== undefined) return existing;
  const id = cache.nextResourceId;
  cache.nextResourceId += 1;
  cache.resourceIds.set(resources, id);
  return id;
}

function translateSourceMatrix(matrix: Matrix, originX: number, originY: number): Matrix {
  if (originX === 0 && originY === 0) return matrix;
  return {
    a: matrix.a,
    b: matrix.b,
    c: matrix.c,
    d: matrix.d,
    e: matrix.e - originX,
    f: matrix.f - originY,
  };
}
