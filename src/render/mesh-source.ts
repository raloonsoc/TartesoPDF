import { invert, type Matrix } from '../content/matrix.ts';
import type { StoredMeshGeometry, StreamedMesh } from '../content/mesh-data.ts';
import { feedMesh } from '../content/mesh-feed.ts';
import { writeMeshColor } from '../content/mesh-shading.ts';
import { type MeshTriangles, meshTriangles, writePatchValues } from '../content/mesh-triangles.ts';
import type { MeshShading } from '../content/shading.ts';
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
import type { PaintArea } from './paint-source.ts';

const TRIANGLE_WORK = 16;
const MAX_MESH_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_STREAMED_CACHE_BYTES = 192 * 1024 * 1024;
export const MAX_CACHED_RASTERS = 1024;

type MeshRaster = MeshCoverage & {
  readonly triangles: MeshTriangles;
  readonly window: PixelWindow;
};

type StreamedRaster = {
  readonly canvas: MeshCanvas;
  readonly shading: MeshShading;
};

export type MeshCache = {
  readonly rasters: WeakMap<object, Map<string, MeshRaster>>;
  readonly canvases: WeakMap<object, Map<string, StreamedRaster>>;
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
    cachedBytes: 0,
    cachedRasters: 0,
  };
}

export function createMeshPixelSource(
  shading: MeshShading,
  allowBackground: boolean,
  matrix: Matrix,
  { visible: bounds, extent, charge }: PaintArea,
  cache: MeshCache,
): MeshPixelSource {
  const inverse = invert(matrix);
  if (inverse === undefined) throw new PdfError('La matriz de un sombreado es singular');
  const { geometry } = shading;
  if (geometry.kind === 'streamed') {
    const raster = streamedRaster(shading, geometry, matrix, extent, cache, charge);
    return streamedPixelSource(raster, allowBackground, inverse, bounds);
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

function streamedRaster(
  shading: MeshShading,
  mesh: StreamedMesh,
  matrix: Matrix,
  extent: PixelWindow,
  cache: MeshCache,
  charge: WorkCharge,
): StreamedRaster {
  const { a, b, c, d, e, f } = matrix;
  const key = [a, b, c, d, e, f, extent.right, extent.bottom].join(',');
  let byKey = cache.canvases.get(mesh);
  const cached = byKey?.get(key);
  if (cached !== undefined)
    return { ...cached, shading: { ...shading, tint: cached.shading.tint } };
  const patched = mesh.type === 6 || mesh.type === 7;
  const canvas = new MeshCanvas(extent, mesh.components, patched, charge);
  const range = feedMesh(mesh, matrix, canvas);
  canvas.flush();
  const tint = shading.tint && { ...shading.tint, low: range.low, high: range.high };
  const raster = { canvas, shading: { ...shading, tint } };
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

function streamedPixelSource(
  { canvas, shading }: StreamedRaster,
  allowBackground: boolean,
  inverse: Matrix,
  bounds: PixelWindow,
): MeshPixelSource {
  const { painted } = canvas;
  const window = {
    left: Math.max(bounds.left, painted.left),
    top: Math.max(bounds.top, painted.top),
    right: Math.min(bounds.right, painted.right),
    bottom: Math.min(bounds.bottom, painted.bottom),
  };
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
