import { PdfError } from '../cos/pdf-error.ts';
import type {
  Color,
  DrawTarget,
  PaintSource,
  ShadingPaintSource,
  StencilPaint,
  TilingPaintSource,
} from '../content/draw-target.ts';
import { interpretTilingPattern } from '../content/interpreter.ts';
import { invert, type Matrix } from '../content/matrix.ts';
import { sampleShading } from '../content/parametric-shading.ts';
import type { ParametricShading } from '../content/shading.ts';
import { chargeWork, type PixelWindow } from '../raster/mesh.ts';
import type { StencilInk } from '../raster/image-draw-pixels.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import { createTransparentSurface, type Surface } from '../raster/surface.ts';
import { createMeshCache, createMeshPixelSource, type MeshCache } from './mesh-source.ts';

const MAX_PATTERN_TILE_DIMENSION = 2048;
const MAX_PATTERN_TILE_PIXELS = 1 << 20;
const MAX_PATTERN_CACHE_PIXELS = 4 * 1024 * 1024;

export type PaintSourceCache = {
  readonly tiles: WeakMap<object, Map<string, Surface>>;
  readonly resourceIds: WeakMap<object, number>;
  nextResourceId: number;
  cachedPixels: number;
  readonly meshes: MeshCache;
};

export function createPaintSourceCache(): PaintSourceCache {
  return {
    tiles: new WeakMap(),
    resourceIds: new WeakMap(),
    nextResourceId: 1,
    cachedPixels: 0,
    meshes: createMeshCache(),
  };
}

export function createPixelSource(
  source: PaintSource,
  originX: number,
  originY: number,
  cache: PaintSourceCache,
  createTileTarget: (surface: Surface) => DrawTarget,
  bounds: PixelWindow,
): PixelSource {
  const localMatrix = translateSourceMatrix(source.matrix, originX, originY);
  if (source.kind === 'shading') {
    const { shading, allowBackground } = source;
    if (shading.kind === 'mesh') {
      return createMeshPixelSource(shading, allowBackground, localMatrix, bounds, cache.meshes);
    }
    return createShadingPixelSource(shading, allowBackground, localMatrix);
  }
  return createTilingPixelSource(source, localMatrix, cache, createTileTarget);
}

export function createStencilInk(
  stencil: StencilPaint,
  originX: number,
  originY: number,
  cache: PaintSourceCache,
  createTileTarget: (surface: Surface) => DrawTarget,
  bounds: PixelWindow,
): StencilInk {
  if (stencil.source === undefined) return { kind: 'color', color: stencil.color };
  const source = createPixelSource(
    stencil.source,
    originX,
    originY,
    cache,
    createTileTarget,
    bounds,
  );
  return { kind: 'source', source };
}

function createShadingPixelSource(
  shading: ParametricShading,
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

export function createShadingFill(
  source: ShadingPaintSource,
  originX: number,
  originY: number,
  cache: PaintSourceCache,
  bounds: PixelWindow,
): { readonly pixels: PixelSource; readonly area: PixelWindow } {
  const localMatrix = translateSourceMatrix(source.matrix, originX, originY);
  const { shading, allowBackground } = source;
  if (shading.kind !== 'mesh') {
    const pixels = createShadingPixelSource(shading, allowBackground, localMatrix);
    return { pixels, area: bounds };
  }
  const pixels = createMeshPixelSource(shading, allowBackground, localMatrix, bounds, cache.meshes);
  const { left, top, right, bottom } = pixels.window;
  chargeWork(cache.meshes.budget, (right - left) * (bottom - top));
  return { pixels, area: pixels.window };
}

function createTilingPixelSource(
  source: TilingPaintSource,
  localMatrix: Matrix,
  cache: PaintSourceCache,
  createTileTarget: (surface: Surface) => DrawTarget,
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
  if (width > MAX_PATTERN_TILE_DIMENSION || height > MAX_PATTERN_TILE_DIMENSION) {
    throw new PdfError(
      `El mosaico del patrón supera la dimensión máxima de ${MAX_PATTERN_TILE_DIMENSION}`,
    );
  }
  const pixels = width * height;
  if (pixels > MAX_PATTERN_TILE_PIXELS) {
    throw new PdfError(
      `El mosaico del patrón supera el límite de ${MAX_PATTERN_TILE_PIXELS} píxeles`,
    );
  }
  const resources = pattern.resources ?? pattern.runtime.fallbackResources;
  const resourceKey = resources === undefined ? 0 : resourceId(cache, resources);
  const key = tileKey(width, height, source.baseColor, resourceKey);
  let tiles = cache.tiles.get(pattern.object);
  let surface = tiles?.get(key);
  if (surface === undefined) {
    if (cache.cachedPixels + pixels > MAX_PATTERN_CACHE_PIXELS) {
      throw new PdfError('Se superó el presupuesto de la caché de mosaicos de la página');
    }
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

function tileDimension(extent: number): number {
  if (!Number.isFinite(extent) || !(extent > 0)) {
    throw new PdfError('El tamaño del mosaico de un patrón no es válido');
  }
  if (extent > MAX_PATTERN_TILE_DIMENSION) {
    throw new PdfError(
      `El mosaico del patrón supera la dimensión máxima de ${MAX_PATTERN_TILE_DIMENSION}`,
    );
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
