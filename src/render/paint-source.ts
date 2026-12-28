import type {
  Color,
  PaintSource,
  ShadingPaintSource,
  StencilPaint,
  TilingPaintSource,
} from '../content/draw-target.ts';
import { interpretTilingPattern } from '../content/interpreter.ts';
import { invert, type Matrix } from '../content/matrix.ts';
import { createShadingSpan, sampleShading } from '../content/parametric-shading.ts';
import type { ParametricShading } from '../content/shading.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { WorkCharge } from '../raster/coverage.ts';
import type { StencilInk } from '../raster/image-draw-pixels.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import { createTransparentSurface, type Stripes, type Surface } from '../raster/surface.ts';
import type { TilePainter } from './frame-paint.ts';
import { createMeshCache, createMeshPixelSource, type MeshCache } from './mesh-source.ts';
import { createWindowPixelSource } from './pattern-window.ts';
import { transferPixels } from './transfer-source.ts';

const MAX_PATTERN_TILE_DIMENSION = 2048;
const MAX_PATTERN_TILE_PIXELS = 1 << 20;
const MAX_PATTERN_CACHE_PIXELS = 4 * 1024 * 1024;
const MAX_OVERLAPPING_CELLS = 4096;
const OVERLAP_TOLERANCE = 1e-9;
const OVERLAPPING_CELL_WORK = 1024;

type Tile = {
  readonly surface: Surface;
  readonly opaque: boolean;
};

export type PaintArea = {
  readonly visible: PixelWindow;
  readonly stripes?: Stripes | undefined;
  readonly painted: () => PixelWindow;
  readonly charge: WorkCharge;
};

export type PaintSourceCache = {
  readonly tiles: WeakMap<object, Map<string, Tile>>;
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
  paintTile: TilePainter,
  area: PaintArea,
): PixelSource {
  const localMatrix = translateSourceMatrix(source.matrix, originX, originY);
  if (source.kind === 'shading') {
    const { shading, allowBackground, transfer } = source;
    const pixels =
      shading.kind === 'mesh'
        ? createMeshPixelSource(shading, allowBackground, localMatrix, area, cache.meshes)
        : createShadingPixelSource(shading, allowBackground, localMatrix);
    return transferPixels(transfer, pixels);
  }
  return createTilingPixelSource(source, localMatrix, cache, paintTile, area);
}

export function createStencilInk(
  stencil: StencilPaint,
  originX: number,
  originY: number,
  cache: PaintSourceCache,
  paintTile: TilePainter,
  area: PaintArea,
): StencilInk {
  if (stencil.source === undefined) return { kind: 'color', color: stencil.color };
  const source = createPixelSource(stencil.source, originX, originY, cache, paintTile, area);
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
  const sample: PixelSource['sample'] = (x, y, out) => {
    const u = inverse.a * x + inverse.c * y + inverse.e;
    const v = inverse.b * x + inverse.d * y + inverse.f;
    sampleShading(shading, u, v, out, allowBackground);
  };
  const span = createShadingSpan(shading);
  if (span === undefined) return { sample };
  let local = new Float64Array(0);
  return {
    sample,
    sampleSpan(points, count, out) {
      if (local.length < 2 * count) local = new Float64Array(2 * count);
      for (let index = 0; index < count; index++) {
        const x = points[2 * index] ?? 0;
        const y = points[2 * index + 1] ?? 0;
        local[2 * index] = inverse.a * x + inverse.c * y + inverse.e;
        local[2 * index + 1] = inverse.b * x + inverse.d * y + inverse.f;
      }
      span(local, count, out, allowBackground);
    },
  };
}

export function createShadingFill(
  source: ShadingPaintSource,
  originX: number,
  originY: number,
  cache: PaintSourceCache,
  area: PaintArea,
): { readonly painted: PixelSource; readonly area: PixelWindow } {
  const localMatrix = translateSourceMatrix(source.matrix, originX, originY);
  const { shading, allowBackground, transfer } = source;
  if (shading.kind !== 'mesh') {
    const pixels = createShadingPixelSource(shading, allowBackground, localMatrix);
    return { painted: transferPixels(transfer, pixels), area: area.visible };
  }
  const pixels = createMeshPixelSource(shading, allowBackground, localMatrix, area, cache.meshes);
  return { painted: transferPixels(transfer, pixels), area: pixels.window };
}

function createTilingPixelSource(
  source: TilingPaintSource,
  localMatrix: Matrix,
  cache: PaintSourceCache,
  paintTile: TilePainter,
  area: PaintArea,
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
  const columns = overlappingCells(pattern.bbox.right - pattern.bbox.left, pattern.xStep);
  const rows = overlappingCells(pattern.bbox.top - pattern.bbox.bottom, pattern.yStep);
  if (!(columns * rows <= MAX_OVERLAPPING_CELLS)) {
    throw new PdfError('Un patrón de mosaico solapa demasiadas celdas');
  }
  const width = tileDimension(pattern.xStep * scaleX);
  const height = tileDimension(pattern.yStep * scaleY);
  const pixels = width * height;
  const resources = pattern.resources ?? pattern.runtime.fallbackResources;
  const resourceKey = resources === undefined ? 0 : resourceId(cache, resources);
  const inks = pattern.directCmyk ? 'directo' : 'imprenta';
  const key = `${tileKey(width, height, source.baseColor, resourceKey)} ${inks}`;
  let tiles = cache.tiles.get(pattern.object);
  let tile = tiles?.get(key);
  const fitsTile =
    width <= MAX_PATTERN_TILE_DIMENSION &&
    height <= MAX_PATTERN_TILE_DIMENSION &&
    pixels <= MAX_PATTERN_TILE_PIXELS;
  if (
    tile === undefined &&
    !(fitsTile && cache.cachedPixels + pixels <= MAX_PATTERN_CACHE_PIXELS)
  ) {
    const window = createWindowPixelSource(
      source,
      localMatrix,
      inverse,
      area.painted(),
      paintTile,
      area.charge,
    );
    return paintedWith(source, window.cells, window.opaque);
  }
  if (tile === undefined) {
    const surface = createTransparentSurface(width, height);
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
    let opaque = true;
    paintTile(surface, (target) => {
      for (let row = 1 - rows; row <= 0; row++) {
        for (let column = 1 - columns; column <= 0; column++) {
          area.charge(OVERLAPPING_CELL_WORK);
          const matrix: Matrix = {
            a: tileMatrix.a,
            b: tileMatrix.b,
            c: tileMatrix.c,
            d: tileMatrix.d,
            e: tileMatrix.e + tileMatrix.a * column * pattern.xStep,
            f: tileMatrix.f + tileMatrix.d * row * pattern.yStep,
          };
          opaque = interpretTilingPattern(pattern, target, matrix, source.baseColor) && opaque;
        }
      }
    });
    if (tiles === undefined) {
      tiles = new Map();
      cache.tiles.set(pattern.object, tiles);
    }
    tile = { surface, opaque };
    tiles.set(key, tile);
  }
  const tileSurface = tile.surface;
  const tileScaleX = width / pattern.xStep;
  const tileScaleY = height / pattern.yStep;
  const xStep = pattern.xStep;
  const yStep = pattern.yStep;
  const originU = pattern.bbox.left;
  const originV = pattern.bbox.bottom;
  const cells: PixelSource = {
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
  return paintedWith(source, cells, tile.opaque);
}

function paintedWith(source: TilingPaintSource, cells: PixelSource, opaque: boolean): PixelSource {
  if (opaque) return transferPixels(source.transfer, cells);
  if (source.enclosing !== undefined) source.enclosing.opaque = false;
  return cells;
}

function overlappingCells(extent: number, step: number): number {
  return Math.max(1, Math.ceil(extent / step - OVERLAP_TOLERANCE));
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
