import { invert, type Matrix } from '../content/matrix.ts';
import { writeMeshColor } from '../content/mesh-shading.ts';
import { type MeshTriangles, meshTriangles } from '../content/mesh-triangles.ts';
import type { MeshShading } from '../content/shading.ts';
import { backgroundSample, clearSample, outsideShadingBBox } from '../content/shading-sample.ts';
import { PdfError } from '../cos/pdf-error.ts';
import {
  chargeWork,
  interpolateTriangle,
  type PixelWindow,
  rasterizeTriangles,
  type WorkBudget,
} from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';

const MAX_MESH_PIXEL_WORK = 1 << 27;
const MAX_MESH_CACHE_BYTES = 64 * 1024 * 1024;

type MeshRaster = {
  readonly triangles: MeshTriangles;
  readonly window: PixelWindow;
  readonly owners: Int32Array;
};

export type MeshCache = {
  readonly rasters: WeakMap<object, Map<string, MeshRaster>>;
  readonly budget: WorkBudget;
  cachedBytes: number;
};

export type MeshPixelSource = PixelSource & {
  readonly window: PixelWindow;
};

export function createMeshCache(): MeshCache {
  return {
    rasters: new WeakMap(),
    budget: { remaining: MAX_MESH_PIXEL_WORK },
    cachedBytes: 0,
  };
}

export function createMeshPixelSource(
  shading: MeshShading,
  allowBackground: boolean,
  matrix: Matrix,
  bounds: PixelWindow,
  cache: MeshCache,
): MeshPixelSource {
  const inverse = invert(matrix);
  if (inverse === undefined) throw new PdfError('La matriz de un sombreado es singular');
  const { triangles, window, owners } = meshRaster(shading, matrix, bounds, cache);
  const width = window.right - window.left;
  const values = new Float64Array(triangles.components);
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
      const owner = inside ? (owners[(row - window.top) * width + column - window.left] ?? -1) : -1;
      if (owner < 0) {
        backgroundSample(shading, allowBackground, out);
        return;
      }
      interpolateTriangle(triangles, triangles.values, owner, x, y, values);
      writeMeshColor(shading, values, out);
    },
  };
}

function meshRaster(
  shading: MeshShading,
  matrix: Matrix,
  bounds: PixelWindow,
  cache: MeshCache,
): MeshRaster {
  const { a, b, c, d, e, f } = matrix;
  const key = [a, b, c, d, e, f, bounds.left, bounds.top, bounds.right, bounds.bottom].join(',');
  let byKey = cache.rasters.get(shading.geometry);
  const cached = byKey?.get(key);
  if (cached !== undefined) return cached;
  chargeWork(cache.budget, 1);
  const triangles = meshTriangles(shading.geometry, matrix);
  chargeWork(cache.budget, triangles.indices.length / 3);
  const window = meshWindow(triangles, bounds);
  const owners = rasterizeTriangles(triangles, window, cache.budget);
  const raster = { triangles, window, owners };
  const bytes =
    owners.byteLength +
    triangles.positions.byteLength +
    triangles.values.byteLength +
    triangles.indices.byteLength;
  if (cache.cachedBytes + bytes <= MAX_MESH_CACHE_BYTES) {
    if (byKey === undefined) {
      byKey = new Map();
      cache.rasters.set(shading.geometry, byKey);
    }
    byKey.set(key, raster);
    cache.cachedBytes += bytes;
  }
  return raster;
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
