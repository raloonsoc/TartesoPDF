import {
  INVALID_MESH_FLAG,
  MeshBitReader,
  type MeshFormat,
  type StoredMesh,
  TRUNCATED_MESH,
} from './mesh-data.ts';

export const MAX_MESH_PATCHES = 1 << 14;
export const PATCH_POINT_VALUES = 32;

export const STREAM_TO_GRID = [0, 1, 2, 3, 7, 11, 15, 14, 13, 12, 8, 4, 5, 6, 10, 9];
export const BOUNDARY_POINTS = 12;
export const SHARED_POINTS = 4;
export const SHARED_COLORS = 2;
const CORNERS = 4;
const INTERIOR_TERMS: readonly (readonly [number, readonly number[]])[] = [
  [5, [0, 1, 4, 3, 12, 13, 7, 15]],
  [6, [3, 2, 7, 0, 15, 14, 4, 12]],
  [9, [12, 13, 8, 15, 0, 1, 11, 3]],
  [10, [15, 14, 11, 12, 3, 2, 8, 0]],
];

export function parsePatchMesh(data: Uint8Array, format: MeshFormat, tensor: boolean): StoredMesh {
  const { components, bitsPerCoordinate, bitsPerComponent, bitsPerFlag } = format;
  const streamPoints = tensor ? STREAM_TO_GRID.length : BOUNDARY_POINTS;
  const stride = CORNERS * components;
  const sharedBits =
    (streamPoints - SHARED_POINTS) * 2 * bitsPerCoordinate +
    (CORNERS - SHARED_COLORS) * components * bitsPerComponent;
  const sharedPartBits =
    SHARED_POINTS * 2 * bitsPerCoordinate + SHARED_COLORS * components * bitsPerComponent;
  const minimumBytes = Math.ceil((bitsPerFlag + sharedBits) / 8);
  const capacity = Math.min(MAX_MESH_PATCHES, Math.floor(data.length / minimumBytes));
  const points = new Float64Array(capacity * PATCH_POINT_VALUES);
  const values = new Float32Array(capacity * stride);
  const reader = new MeshBitReader(data, format);
  let count = 0;
  let problem: string | undefined;
  while (count < capacity && reader.remainingBits() >= bitsPerFlag) {
    const flag = reader.readFlag();
    if (reader.remainingBits() < sharedBits + (flag === 0 ? sharedPartBits : 0)) {
      problem = TRUNCATED_MESH;
      break;
    }
    if (flag !== 0 && count === 0) {
      problem = INVALID_MESH_FLAG;
      break;
    }
    const base = count * PATCH_POINT_VALUES;
    if (flag !== 0) {
      shareEdge(points, values, count, flag, components);
    }
    for (let index = flag === 0 ? 0 : SHARED_POINTS; index < streamPoints; index++) {
      reader.readPoint(points, base + 2 * (STREAM_TO_GRID[index] ?? 0));
    }
    for (let corner = flag === 0 ? 0 : SHARED_COLORS; corner < CORNERS; corner++) {
      reader.readColor(values, count * stride + corner * components);
    }
    reader.align();
    if (!tensor) deriveInterior(points, base);
    count++;
  }
  const limited = count === MAX_MESH_PATCHES && reader.remainingBits() >= 8;
  if (problem === undefined && reader.remainingBits() >= 8) {
    problem =
      count === MAX_MESH_PATCHES
        ? `La malla supera el tope de ${MAX_MESH_PATCHES} parches`
        : TRUNCATED_MESH;
  }
  const geometry = {
    kind: 'patches' as const,
    components,
    points: points.slice(0, count * PATCH_POINT_VALUES),
    values: values.slice(0, count * stride),
    count,
  };
  return { geometry, problem, limited };
}

export function shareEdge(
  points: Float64Array,
  values: Float32Array,
  patch: number,
  flag: number,
  components: number,
): void {
  const base = patch * PATCH_POINT_VALUES;
  const previous = base - PATCH_POINT_VALUES;
  for (let index = 0; index < SHARED_POINTS; index++) {
    const source = STREAM_TO_GRID[(3 * flag + index) % BOUNDARY_POINTS] ?? 0;
    const target = STREAM_TO_GRID[index] ?? 0;
    points[base + 2 * target] = points[previous + 2 * source] ?? 0;
    points[base + 2 * target + 1] = points[previous + 2 * source + 1] ?? 0;
  }
  const stride = CORNERS * components;
  for (let corner = 0; corner < SHARED_COLORS; corner++) {
    const source = (patch - 1) * stride + ((flag + corner) % CORNERS) * components;
    const target = patch * stride + corner * components;
    for (let index = 0; index < components; index++) {
      values[target + index] = values[source + index] ?? 0;
    }
  }
}

export function deriveInterior(points: Float64Array, base: number): void {
  for (const [target, terms] of INTERIOR_TERMS) {
    for (let axis = 0; axis < 2; axis++) {
      const at = (term: number): number => points[base + 2 * (terms[term] ?? 0) + axis] ?? 0;
      points[base + 2 * target + axis] =
        (-4 * at(0) + 6 * (at(1) + at(2)) - 2 * (at(3) + at(4)) + 3 * (at(5) + at(6)) - at(7)) / 9;
    }
  }
}
