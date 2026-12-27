import type { Matrix } from './matrix.ts';
import type { MeshGeometry } from './mesh-data.ts';
import { PATCH_POINT_VALUES } from './mesh-patch-data.ts';

export type MeshTriangles = {
  readonly components: number;
  readonly positions: Float64Array;
  readonly values: Float32Array;
  readonly indices: Int32Array;
};

type Patches = Extract<MeshGeometry, { readonly kind: 'patches' }>;

const TARGET_CELL_PIXELS = 4;
const MAX_SUBDIVISION = 64;
const MAX_PATCH_TRIANGLES = 1 << 19;
const MAX_PATCH_VALUES = 1 << 22;

export function meshTriangles(geometry: MeshGeometry, matrix: Matrix): MeshTriangles {
  const points = transformPoints(geometry.points, matrix);
  if (geometry.kind === 'patches') return tessellatePatches(geometry, points);
  const { components, values, indices } = geometry;
  return { components, positions: points, values, indices };
}

function transformPoints(points: Float64Array, matrix: Matrix): Float64Array {
  const result = new Float64Array(points.length);
  for (let index = 0; index < points.length; index += 2) {
    const x = points[index] ?? 0;
    const y = points[index + 1] ?? 0;
    result[index] = matrix.a * x + matrix.c * y + matrix.e;
    result[index + 1] = matrix.b * x + matrix.d * y + matrix.f;
  }
  return result;
}

function tessellatePatches(patches: Patches, control: Float64Array): MeshTriangles {
  const { components, count } = patches;
  const level = subdivisionLevel(control, count, components);
  const side = level + 1;
  const positions = new Float64Array(count * side * side * 2);
  const values = new Float32Array(count * side * side * components);
  const indices = new Int32Array(count * level * level * 6);
  const basis = bernsteinTable(level);
  let used = 0;
  for (let patch = 0; patch < count; patch++) {
    const first = patch * side * side;
    for (let row = 0; row < side; row++) {
      for (let column = 0; column < side; column++) {
        const vertex = first + row * side + column;
        writeSurfacePoint(control, patch, basis, column, row, positions, vertex);
        writeCornerBlend(patches, patch, column / level, row / level, values, vertex);
      }
    }
    for (let row = 0; row < level; row++) {
      for (let column = 0; column < level; column++) {
        const corner = first + row * side + column;
        indices[used++] = corner;
        indices[used++] = corner + 1;
        indices[used++] = corner + side + 1;
        indices[used++] = corner;
        indices[used++] = corner + side + 1;
        indices[used++] = corner + side;
      }
    }
  }
  return { components, positions, values, indices };
}

function subdivisionLevel(control: Float64Array, count: number, components: number): number {
  let longest = 0;
  for (let patch = 0; patch < count; patch++) {
    const base = patch * PATCH_POINT_VALUES;
    for (let line = 0; line < 4; line++) {
      const alongV = polygonLength(control, base + 8 * line, 2);
      const alongU = polygonLength(control, base + 2 * line, 8);
      if (alongV > longest) longest = alongV;
      if (alongU > longest) longest = alongU;
    }
  }
  let level = Math.min(MAX_SUBDIVISION, Math.max(1, Math.ceil(longest / TARGET_CELL_PIXELS)));
  while (
    level > 1 &&
    (count * 2 * level * level > MAX_PATCH_TRIANGLES ||
      count * (level + 1) * (level + 1) * components > MAX_PATCH_VALUES)
  ) {
    level--;
  }
  return level;
}

function polygonLength(control: Float64Array, start: number, step: number): number {
  let length = 0;
  for (let segment = 0; segment < 3; segment++) {
    const from = start + segment * step;
    const to = from + step;
    length += Math.hypot(
      (control[to] ?? 0) - (control[from] ?? 0),
      (control[to + 1] ?? 0) - (control[from + 1] ?? 0),
    );
  }
  return length;
}

function bernsteinTable(level: number): Float64Array {
  const table = new Float64Array((level + 1) * 4);
  for (let step = 0; step <= level; step++) {
    const t = step / level;
    const rest = 1 - t;
    table[4 * step] = rest * rest * rest;
    table[4 * step + 1] = 3 * t * rest * rest;
    table[4 * step + 2] = 3 * t * t * rest;
    table[4 * step + 3] = t * t * t;
  }
  return table;
}

function writeSurfacePoint(
  control: Float64Array,
  patch: number,
  basis: Float64Array,
  column: number,
  row: number,
  positions: Float64Array,
  vertex: number,
): void {
  let x = 0;
  let y = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const weight = (basis[4 * column + i] ?? 0) * (basis[4 * row + j] ?? 0);
      const offset = patch * PATCH_POINT_VALUES + 2 * (4 * i + j);
      x += weight * (control[offset] ?? 0);
      y += weight * (control[offset + 1] ?? 0);
    }
  }
  positions[2 * vertex] = x;
  positions[2 * vertex + 1] = y;
}

function writeCornerBlend(
  patches: Patches,
  patch: number,
  u: number,
  v: number,
  values: Float32Array,
  vertex: number,
): void {
  const { components } = patches;
  const base = patch * 4 * components;
  for (let index = 0; index < components; index++) {
    values[vertex * components + index] =
      (1 - u) * (1 - v) * (patches.values[base + index] ?? 0) +
      (1 - u) * v * (patches.values[base + components + index] ?? 0) +
      u * v * (patches.values[base + 2 * components + index] ?? 0) +
      u * (1 - v) * (patches.values[base + 3 * components + index] ?? 0);
  }
}
