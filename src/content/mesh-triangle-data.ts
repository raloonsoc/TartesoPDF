import {
  INVALID_MESH_FLAG,
  MeshBitReader,
  type MeshFormat,
  type StoredMesh,
  TRUNCATED_MESH,
} from './mesh-data.ts';

export const MAX_MESH_VERTICES = 1 << 18;

const VERTEX_LIMIT = `La malla supera el tope de ${MAX_MESH_VERTICES} vértices`;

export function parseFreeFormMesh(data: Uint8Array, format: MeshFormat): StoredMesh {
  const { components } = format;
  const vertexBits =
    format.bitsPerFlag + 2 * format.bitsPerCoordinate + components * format.bitsPerComponent;
  const vertexBytes = Math.ceil(vertexBits / 8);
  const capacity = Math.min(MAX_MESH_VERTICES, Math.floor(data.length / vertexBytes));
  const points = new Float64Array(capacity * 2);
  const values = new Float32Array(capacity * components);
  const indices = new Int32Array(capacity * 3);
  const reader = new MeshBitReader(data, format);
  let used = 0;
  let pending = 0;
  let first = 0;
  let second = 0;
  let third = -1;
  let count = 0;
  let problem: string | undefined;
  for (; count < capacity; count++) {
    const flag = reader.readFlag();
    reader.readPoint(points, count * 2);
    reader.readColor(values, count * components);
    reader.align();
    if (pending === 2) {
      second = count;
      pending = 1;
      continue;
    }
    if (pending === 1) {
      pending = 0;
    } else if (flag === 0) {
      first = count;
      pending = 2;
      third = -1;
      continue;
    } else if (flag === 3 || third < 0) {
      problem = INVALID_MESH_FLAG;
      break;
    } else {
      if (flag === 1) first = second;
      second = third;
    }
    third = count;
    indices[used++] = first;
    indices[used++] = second;
    indices[used++] = third;
  }
  if (problem === undefined) {
    if (reader.remainingBits() >= 8) {
      problem = count === MAX_MESH_VERTICES ? VERTEX_LIMIT : TRUNCATED_MESH;
    } else if (pending > 0) {
      problem = TRUNCATED_MESH;
    }
  }
  const geometry = {
    kind: 'triangles' as const,
    components,
    points: points.slice(0, count * 2),
    values: values.slice(0, count * components),
    indices: indices.slice(0, used),
  };
  return { geometry, problem, limited: problem === VERTEX_LIMIT };
}

export function parseLatticeMesh(
  data: Uint8Array,
  format: MeshFormat,
  verticesPerRow: number,
): StoredMesh {
  const { components } = format;
  const vertexBits = 2 * format.bitsPerCoordinate + components * format.bitsPerComponent;
  const vertexBytes = Math.ceil(vertexBits / 8);
  const capacity = Math.min(MAX_MESH_VERTICES, Math.floor(data.length / vertexBytes));
  const points = new Float64Array(capacity * 2);
  const values = new Float32Array(capacity * components);
  const reader = new MeshBitReader(data, format);
  for (let vertex = 0; vertex < capacity; vertex++) {
    reader.readPoint(points, vertex * 2);
    reader.readColor(values, vertex * components);
    reader.align();
  }
  const rows = Math.floor(capacity / verticesPerRow);
  const cells = Math.max(0, rows - 1) * (verticesPerRow - 1);
  const indices = new Int32Array(cells * 6);
  let used = 0;
  for (let row = 0; row + 1 < rows; row++) {
    for (let column = 0; column + 1 < verticesPerRow; column++) {
      const corner = row * verticesPerRow + column;
      const below = corner + verticesPerRow;
      indices[used++] = corner;
      indices[used++] = corner + 1;
      indices[used++] = below;
      indices[used++] = corner + 1;
      indices[used++] = below;
      indices[used++] = below + 1;
    }
  }
  const limited = capacity === MAX_MESH_VERTICES && reader.remainingBits() >= vertexBytes * 8;
  const incomplete = rows < 2 || capacity % verticesPerRow !== 0 || reader.remainingBits() >= 8;
  const problem = limited ? VERTEX_LIMIT : incomplete ? TRUNCATED_MESH : undefined;
  const drawn = rows < 2 ? 0 : rows * verticesPerRow;
  const geometry = {
    kind: 'triangles' as const,
    components,
    points: points.slice(0, drawn * 2),
    values: values.slice(0, drawn * components),
    indices,
  };
  return { geometry, problem, limited };
}
