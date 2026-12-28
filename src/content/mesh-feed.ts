import type { Matrix } from './matrix.ts';
import { INVALID_MESH_FLAG, type StreamedMesh, TRUNCATED_MESH } from './mesh-data.ts';
import { feedPatches } from './mesh-patch-feed.ts';
import { type MeshRange, MeshRecords, type MeshSink, writeColors } from './mesh-records.ts';
import { PdfError } from '../cos/pdf-error.ts';

export const MAX_STREAMED_ROW_VALUES = 1 << 22;

const POSITION_VALUES = 2;
const VERTEX_SLOTS = 4;

type VertexReader = {
  readonly records: MeshRecords;
  readonly bytes: number;
  read(target: Float64Array, offset: number): number;
};

export function feedMesh(mesh: StreamedMesh, matrix: Matrix, sink: MeshSink): MeshRange {
  const range = { low: Number.POSITIVE_INFINITY, high: Number.NEGATIVE_INFINITY };
  if (mesh.type === 6 || mesh.type === 7) {
    feedPatches(mesh, matrix, sink, range);
    return range;
  }
  const bytes = mesh.open();
  try {
    const vertices = vertexReader(mesh, matrix, new MeshRecords(bytes, mesh), range);
    const malformed =
      mesh.type === 4 ? feedFreeForm(mesh, vertices, sink) : feedLattice(mesh, vertices, sink);
    const problem = bytes.fault() ?? malformed;
    if (problem !== undefined) bytes.report(problem);
  } finally {
    bytes.close();
  }
  return range;
}

function vertexReader(
  mesh: StreamedMesh,
  matrix: Matrix,
  records: MeshRecords,
  range: MeshRange,
): VertexReader {
  const { format } = mesh;
  const flagBits = mesh.type === 4 ? format.bitsPerFlag : 0;
  const bytes = Math.ceil(
    (flagBits + 2 * format.bitsPerCoordinate + format.components * format.bitsPerComponent) / 8,
  );
  const raw = new Float32Array(format.components);
  const { reader } = records;
  return {
    records,
    bytes,
    read(target, offset) {
      records.seekRecord();
      const flag = flagBits === 0 ? 0 : reader.readFlag();
      reader.readPoint(target, offset);
      reader.readColor(raw, 0);
      records.skip(bytes);
      const x = target[offset] ?? 0;
      const y = target[offset + 1] ?? 0;
      target[offset] = matrix.a * x + matrix.c * y + matrix.e;
      target[offset + 1] = matrix.b * x + matrix.d * y + matrix.f;
      writeColors(mesh, raw, 0, target, offset + POSITION_VALUES, range);
      return flag;
    },
  };
}

function feedFreeForm(
  mesh: StreamedMesh,
  source: VertexReader,
  sink: MeshSink,
): string | undefined {
  const stride = POSITION_VALUES + mesh.components;
  const vertices = new Float64Array(VERTEX_SLOTS * stride);
  let first = -1;
  let second = -1;
  let third = -1;
  let pending = 0;
  while (source.records.has(source.bytes)) {
    let slot = 0;
    while (slot === first || slot === second || slot === third) slot++;
    const flag = source.read(vertices, slot * stride);
    if (pending === 2) {
      second = slot;
      pending = 1;
      continue;
    }
    if (pending === 1) {
      pending = 0;
    } else if (flag === 0) {
      first = slot;
      second = -1;
      third = -1;
      pending = 2;
      continue;
    } else if (flag === 3 || third < 0) {
      return INVALID_MESH_FLAG;
    } else {
      if (flag === 1) first = second;
      second = third;
    }
    third = slot;
    sink.draw(vertices, first * stride, second * stride, third * stride);
  }
  return source.records.leftover > 0 || pending > 0 ? TRUNCATED_MESH : undefined;
}

function feedLattice(mesh: StreamedMesh, source: VertexReader, sink: MeshSink): string | undefined {
  const { verticesPerRow } = mesh;
  const stride = POSITION_VALUES + mesh.components;
  const rowValues = verticesPerRow * stride;
  if (rowValues > MAX_STREAMED_ROW_VALUES) {
    throw new PdfError('Las filas de la malla superan el tope de memoria');
  }
  const vertices = new Float64Array(2 * rowValues);
  let rows = 0;
  let column = 0;
  while (source.records.has(source.bytes)) {
    const row = (rows % 2) * rowValues;
    source.read(vertices, row + column * stride);
    column++;
    if (column < verticesPerRow) continue;
    column = 0;
    rows++;
    if (rows < 2) continue;
    const above = rowValues - row;
    for (let cell = 0; cell + 1 < verticesPerRow; cell++) {
      const corner = above + cell * stride;
      const below = row + cell * stride;
      sink.draw(vertices, corner, corner + stride, below);
      sink.draw(vertices, corner + stride, below, below + stride);
    }
  }
  const complete = rows >= 2 && column === 0 && source.records.leftover === 0;
  return complete ? undefined : TRUNCATED_MESH;
}
