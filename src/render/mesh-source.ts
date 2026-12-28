import { invert, type Matrix } from '../content/matrix.ts';
import type { StoredMeshGeometry, StreamedMesh } from '../content/mesh-data.ts';
import { feedMesh } from '../content/mesh-feed.ts';
import type { MeshRange } from '../content/mesh-records.ts';
import { writeMeshColor } from '../content/mesh-shading.ts';
import { type MeshTriangles, meshTriangles, writePatchValues } from '../content/mesh-triangles.ts';
import type { MeshShading, TintFunction } from '../content/shading.ts';
import { backgroundSample, clearSample, outsideShadingBBox } from '../content/shading-sample.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { WorkCharge } from '../raster/coverage.ts';
import {
  interpolateTriangle,
  type MeshCoverage,
  type PixelWindow,
  rasterizeTriangles,
} from '../raster/mesh.ts';
import { MeshCanvas } from '../raster/mesh-canvas.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import type { Stripes } from '../raster/surface.ts';
import type { PaintArea } from './paint-source.ts';

const TRIANGLE_WORK = 16;
const MAX_MESH_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_STREAMED_CACHE_BYTES = 192 * 1024 * 1024;
const MAX_WIDENED_CELLS = 1 << 28;
export const MAX_CACHED_RASTERS = 1024;

type MeshRaster = MeshCoverage & {
  readonly triangles: MeshTriangles;
  readonly window: PixelWindow;
};

type StreamedRaster = {
  readonly canvas: MeshCanvas;
  readonly window: PixelWindow;
  readonly range: MeshRange;
};

export type MeshCache = {
  readonly rasters: WeakMap<object, Map<string, MeshRaster>>;
  readonly canvases: WeakMap<object, Map<string, StreamedRaster>>;
  readonly tints: WeakMap<TintFunction, TintFunction>;
  cachedBytes: number;
  cachedRasters: number;
};

export type MeshPixelSource = PixelSource & {
  readonly window: PixelWindow;
};

export function createMeshCache(): MeshCache {
  return {
    rasters: new WeakMap(),
    canvases: new WeakMap(),
    tints: new WeakMap(),
    cachedBytes: 0,
    cachedRasters: 0,
  };
}

export function createMeshPixelSource(
  shading: MeshShading,
  allowBackground: boolean,
  matrix: Matrix,
  { visible: bounds, extent, stripes, charge }: PaintArea,
  cache: MeshCache,
): MeshPixelSource {
  const inverse = invert(matrix);
  if (inverse === undefined) throw new PdfError('La matriz de un sombreado es singular');
  const { geometry } = shading;
  if (geometry.kind === 'streamed') {
    const boxed = shadingBounds(shading, matrix, extent);
    const requested = intersectWindows(bounds, boxed);
    const target = { matrix, requested, whole: boxed, stripes };
    const raster = streamedRaster(geometry, target, cache, charge);
    const tinted = { ...shading, tint: rangedTint(cache, shading.tint, raster.range) };
    return streamedPixelSource(raster.canvas, tinted, allowBackground, inverse, bounds);
  }
  const { triangles, window, owners, parameters } = meshRaster(
    geometry,
    matrix,
    bounds,
    cache,
    charge,
  );
  const width = window.right - window.left;
  const values = new Float64Array(geometry.components);
  return {
    window: allowBackground ? bounds : window,
    sample(x, y, out) {
      const u = inverse.a * x + inverse.c * y + inverse.e;
      const v = inverse.b * x + inverse.d * y + inverse.f;
      if (outsideShadingBBox(shading, u, v)) {
        clearSample(out);
        return;
      }
      const column = Math.floor(x);
      const row = Math.floor(y);
      const inside =
        column >= window.left && column < window.right && row >= window.top && row < window.bottom;
      const pixel = (row - window.top) * width + column - window.left;
      const owner = inside ? (owners[pixel] ?? -1) : -1;
      if (owner < 0) {
        backgroundSample(shading, allowBackground, out);
        return;
      }
      if (geometry.kind === 'triangles') {
        interpolateTriangle(triangles, geometry.values, owner, x, y, values);
      } else {
        const patch = Math.floor(owner / (triangles.groups?.trianglesPerGroup ?? 1));
        const s = parameters[2 * pixel] ?? 0;
        const t = parameters[2 * pixel + 1] ?? 0;
        writePatchValues(geometry, patch, s, t, values);
      }
      writeMeshColor(shading, values, out);
    },
  };
}

function meshRaster(
  geometry: StoredMeshGeometry,
  matrix: Matrix,
  bounds: PixelWindow,
  cache: MeshCache,
  charge: WorkCharge,
): MeshRaster {
  const { a, b, c, d, e, f } = matrix;
  const key = [a, b, c, d, e, f, bounds.left, bounds.top, bounds.right, bounds.bottom].join(',');
  let byKey = cache.rasters.get(geometry);
  const cached = byKey?.get(key);
  if (cached !== undefined) return cached;
  const triangles = meshTriangles(geometry, matrix);
  charge((triangles.indices.length / 3) * TRIANGLE_WORK);
  const window = meshWindow(triangles, bounds);
  const coverage = rasterizeTriangles(triangles, window, charge);
  const raster = { ...coverage, triangles, window };
  const bytes =
    coverage.owners.buffer.byteLength +
    coverage.parameters.buffer.byteLength +
    triangles.positions.buffer.byteLength +
    triangles.indices.buffer.byteLength +
    (triangles.groups?.parameters.buffer.byteLength ?? 0);
  if (
    cache.cachedRasters < MAX_CACHED_RASTERS &&
    cache.cachedBytes + bytes <= MAX_MESH_CACHE_BYTES
  ) {
    if (byKey === undefined) {
      byKey = new Map();
      cache.rasters.set(geometry, byKey);
    }
    byKey.set(key, raster);
    cache.cachedBytes += bytes;
    cache.cachedRasters += 1;
  }
  return raster;
}

type CanvasTarget = {
  readonly matrix: Matrix;
  readonly requested: PixelWindow;
  readonly whole: PixelWindow;
  readonly stripes: Stripes | undefined;
};

function streamedRaster(
  mesh: StreamedMesh,
  { matrix, requested, whole, stripes }: CanvasTarget,
  cache: MeshCache,
  charge: WorkCharge,
): StreamedRaster {
  const patched = mesh.type === 6 || mesh.type === 7;
  if (windowArea(requested) === 0) {
    const canvas = new MeshCanvas(requested, mesh.components, patched, charge);
    return { canvas, window: requested, range: { low: 0, high: 0 } };
  }
  const { a, b, c, d, e, f } = matrix;
  const key = [a, b, c, d, e, f, stripes?.index, stripes?.count, stripes?.offset].join(',');
  let byKey = cache.canvases.get(mesh);
  const previous = byKey?.get(key);
  if (previous !== undefined && containsWindow(previous.window, requested)) return previous;
  const widen =
    previous !== undefined &&
    (previous.canvas.visitedCells / windowArea(previous.window)) * windowArea(whole) <=
      MAX_WIDENED_CELLS &&
    MeshCanvas.fits(whole, mesh.components, patched);
  const window = widen ? whole : requested;
  const canvas = new MeshCanvas(window, mesh.components, patched, charge, stripes);
  const range = feedMesh(mesh, matrix, canvas);
  canvas.flush();
  const raster = { canvas, window, range };
  if (previous !== undefined) {
    byKey?.delete(key);
    cache.cachedBytes -= previous.canvas.retainedBytes;
    cache.cachedRasters -= 1;
  }
  if (
    cache.cachedRasters < MAX_CACHED_RASTERS &&
    cache.cachedBytes + canvas.retainedBytes <= MAX_STREAMED_CACHE_BYTES
  ) {
    if (byKey === undefined) {
      byKey = new Map();
      cache.canvases.set(mesh, byKey);
    }
    byKey.set(key, raster);
    cache.cachedBytes += canvas.retainedBytes;
    cache.cachedRasters += 1;
  }
  return raster;
}

function rangedTint(
  cache: MeshCache,
  tint: TintFunction | undefined,
  { low, high }: MeshRange,
): TintFunction | undefined {
  if (tint === undefined) return undefined;
  const known = cache.tints.get(tint);
  if (known !== undefined && known.low === low && known.high === high) return known;
  const ranged = { function: tint.function, low, high, table: undefined };
  cache.tints.set(tint, ranged);
  return ranged;
}

function shadingBounds(shading: MeshShading, matrix: Matrix, extent: PixelWindow): PixelWindow {
  const box = shading.bbox;
  if (box === undefined) return extent;
  const { a, b, c, d, e, f } = matrix;
  const columns: number[] = [];
  const rows: number[] = [];
  for (const x of [box.left, box.right]) {
    for (const y of [box.bottom, box.top]) {
      columns.push(a * x + c * y + e);
      rows.push(b * x + d * y + f);
    }
  }
  return intersectWindows(extent, {
    left: Math.floor(Math.min(...columns)),
    top: Math.floor(Math.min(...rows)),
    right: Math.ceil(Math.max(...columns)),
    bottom: Math.ceil(Math.max(...rows)),
  });
}

function intersectWindows(first: PixelWindow, second: PixelWindow): PixelWindow {
  const left = Math.max(first.left, second.left);
  const top = Math.max(first.top, second.top);
  const right = Math.min(first.right, second.right);
  const bottom = Math.min(first.bottom, second.bottom);
  if (!(right > left) || !(bottom > top)) return { left: 0, top: 0, right: 0, bottom: 0 };
  return { left, top, right, bottom };
}

function containsWindow(outer: PixelWindow, inner: PixelWindow): boolean {
  return (
    inner.left >= outer.left &&
    inner.top >= outer.top &&
    inner.right <= outer.right &&
    inner.bottom <= outer.bottom
  );
}

function windowArea(window: PixelWindow): number {
  return (window.right - window.left) * (window.bottom - window.top);
}

function streamedPixelSource(
  canvas: MeshCanvas,
  shading: MeshShading,
  allowBackground: boolean,
  inverse: Matrix,
  bounds: PixelWindow,
): MeshPixelSource {
  const window = intersectWindows(bounds, canvas.painted);
  const values = new Float64Array(shading.geometry.components);
  return {
    window: allowBackground ? bounds : window,
    sample(x, y, out) {
      const u = inverse.a * x + inverse.c * y + inverse.e;
      const v = inverse.b * x + inverse.d * y + inverse.f;
      if (outsideShadingBBox(shading, u, v)) {
        clearSample(out);
        return;
      }
      if (!canvas.read(Math.floor(x), Math.floor(y), values)) {
        backgroundSample(shading, allowBackground, out);
        return;
      }
      writeMeshColor(shading, values, out);
    },
  };
}

function meshWindow(triangles: MeshTriangles, bounds: PixelWindow): PixelWindow {
  const { positions, indices } = triangles;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const index of indices) {
    const x = positions[2 * index] ?? 0;
    const y = positions[2 * index + 1] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const left = Math.max(bounds.left, Math.floor(minX));
  const top = Math.max(bounds.top, Math.floor(minY));
  const right = Math.min(bounds.right, Math.ceil(maxX));
  const bottom = Math.min(bounds.bottom, Math.ceil(maxY));
  if (!(right > left) || !(bottom > top)) return { left: 0, top: 0, right: 0, bottom: 0 };
  return { left, top, right, bottom };
}
