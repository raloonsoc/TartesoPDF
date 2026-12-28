import { expect, test } from 'bun:test';
import type { MeshShading } from '../src/content/shading.ts';
import { createMeshCache, createMeshPixelSource } from '../src/render/mesh-source.ts';

const EMPTY_MESH: MeshShading = {
  kind: 'mesh',
  colorSpace: { kind: 'gray', components: 1, ranges: Float64Array.of(0, 1) },
  rgb: new Float64Array(3),
  background: undefined,
  bbox: undefined,
  geometry: {
    kind: 'triangles',
    components: 1,
    points: new Float64Array(0),
    values: new Float32Array(0),
    indices: new Int32Array(0),
  },
  problem: undefined,
  tint: undefined,
};

test('la caché de rasterizados de mallas limita el número de entradas', () => {
  const cache = createMeshCache();
  const bounds = { left: 0, top: 0, right: 10, bottom: 10 };
  const area = { visible: bounds, extent: bounds, painted: () => bounds, charge: () => {} };
  for (let index = 0; index < 2000; index++) {
    const matrix = { a: 1, b: 0, c: 0, d: 1, e: index, f: 0 };
    createMeshPixelSource(EMPTY_MESH, false, matrix, area, cache);
  }
  expect(cache.cachedRasters).toBe(1024);
});
