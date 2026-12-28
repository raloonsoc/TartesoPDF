import { expect, test } from 'bun:test';
import type { MeshFormat, StoredMeshGeometry } from '../src/content/mesh-data.ts';
import { parsePatchMesh } from '../src/content/mesh-patch-data.ts';
import { parseFreeFormMesh, parseLatticeMesh } from '../src/content/mesh-triangle-data.ts';

const FORMAT: MeshFormat = {
  bitsPerCoordinate: 8,
  bitsPerComponent: 8,
  bitsPerFlag: 8,
  components: 1,
  decode: Float64Array.of(0, 255, 0, 255, 0, 1),
};

function invalidFirstFlag(): Uint8Array {
  const data = new Uint8Array(1 << 20);
  data[0] = 1;
  return data;
}

function retainedBytes(geometry: StoredMeshGeometry): number {
  const indices = geometry.kind === 'triangles' ? geometry.indices.buffer.byteLength : 0;
  return geometry.points.buffer.byteLength + geometry.values.buffer.byteLength + indices;
}

test('una malla libre sin triángulos no retiene memoria', () => {
  const { geometry } = parseFreeFormMesh(invalidFirstFlag(), FORMAT);
  expect(retainedBytes(geometry)).toBe(0);
});

test('una malla de parches sin parches no retiene memoria', () => {
  const { geometry } = parsePatchMesh(invalidFirstFlag(), FORMAT, false);
  expect(retainedBytes(geometry)).toBe(0);
});

test('una retícula sin una fila completa no retiene memoria', () => {
  const { geometry } = parseLatticeMesh(new Uint8Array(1 << 20), FORMAT, 1 << 19);
  expect(retainedBytes(geometry)).toBe(0);
});
