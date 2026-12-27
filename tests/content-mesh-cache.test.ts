import { expect, test } from 'bun:test';
import { MAX_CACHED_MESHES, MeshCache } from '../src/content/mesh-cache.ts';
import type { ParsedMesh } from '../src/content/mesh-data.ts';
import type { PdfStream } from '../src/cos/objects.ts';

function stream(): PdfStream {
  return {
    kind: 'stream',
    dictionary: { kind: 'dictionary', entries: new Map() },
    dataStart: 0,
  };
}

function mesh(bufferBytes: number): ParsedMesh {
  const buffer = new ArrayBuffer(bufferBytes);
  return {
    geometry: {
      kind: 'triangles',
      components: 1,
      points: new Float64Array(buffer, 0, 0),
      values: new Float32Array(0),
      indices: new Int32Array(0),
    },
    problem: undefined,
  };
}

test('la caché de mallas limita el número de entradas', () => {
  const cache = new MeshCache();
  const first = stream();
  cache.remember(first, undefined, mesh(0));
  for (let index = 0; index < MAX_CACHED_MESHES; index++) {
    cache.remember(stream(), undefined, mesh(0));
  }
  expect(cache.find(first, 1, undefined)).toBeUndefined();
});

test('la caché de mallas cuenta el buffer entero de una vista vacía', () => {
  const cache = new MeshCache();
  const first = stream();
  const second = stream();
  cache.remember(first, undefined, mesh(40 * 1024 * 1024));
  expect(cache.find(first, 1, undefined)).toBeDefined();
  cache.remember(second, undefined, mesh(40 * 1024 * 1024));
  expect(cache.find(first, 1, undefined)).toBeUndefined();
  expect(cache.find(second, 1, undefined)).toBeDefined();
});

test('la caché de mallas distingue la paleta con la que se expandió', () => {
  const cache = new MeshCache();
  const first = stream();
  cache.remember(first, Float64Array.of(1, 0, 0), mesh(0));
  expect(cache.find(first, 1, Float64Array.of(1, 0, 0))).toBeDefined();
  expect(cache.find(first, 1, Float64Array.of(0, 0, 1))).toBeUndefined();
});
