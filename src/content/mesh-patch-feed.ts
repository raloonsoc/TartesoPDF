import type { Matrix } from './matrix.ts';
import { INVALID_MESH_FLAG, type StreamedMesh, TRUNCATED_MESH } from './mesh-data.ts';
import {
  BOUNDARY_POINTS,
  deriveInterior,
  PATCH_POINT_VALUES,
  SHARED_COLORS,
  SHARED_POINTS,
  shareEdge,
  STREAM_TO_GRID,
} from './mesh-patch-data.ts';
import { type MeshRange, MeshRecords, type MeshSink, writeColors } from './mesh-records.ts';
import {
  bernsteinTable,
  MAX_SUBDIVISION,
  polygonLength,
  TARGET_CELL_PIXELS,
  writeSurfacePoint,
} from './mesh-triangles.ts';

const MAX_STREAMED_PATCH_TRIANGLES = 1 << 26;
const CORNERS = 4;
const VERTEX_VALUES = 4;

type PatchVisit = (control: Float64Array, corners: Float64Array) => void;

export function feedPatches(
  mesh: StreamedMesh,
  matrix: Matrix,
  sink: MeshSink,
  range: MeshRange,
): void {
  let longest = 0;
  let count = 0;
  readPatches(mesh, matrix, range, (control) => {
    count++;
    for (let line = 0; line < 4; line++) {
      longest = Math.max(
        longest,
        polygonLength(control, 8 * line, 2),
        polygonLength(control, 2 * line, 8),
      );
    }
  });
  let level = Math.min(MAX_SUBDIVISION, Math.max(1, Math.ceil(longest / TARGET_CELL_PIXELS)));
  while (level > 1 && count * 2 * level * level > MAX_STREAMED_PATCH_TRIANGLES) level--;
  const report = readPatches(mesh, matrix, range, patchDrawer(level, sink));
  if (report !== undefined) report();
}

function patchDrawer(level: number, sink: MeshSink): PatchVisit {
  const side = level + 1;
  const basis = bernsteinTable(level);
  const positions = new Float64Array(side * side * 2);
  const vertices = new Float64Array(side * side * VERTEX_VALUES);
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const offset = (row * side + column) * VERTEX_VALUES;
      vertices[offset + 2] = Math.fround(column / level);
      vertices[offset + 3] = Math.fround(row / level);
    }
  }
  const across = side * VERTEX_VALUES;
  return (control, corners) => {
    for (let row = 0; row < side; row++) {
      for (let column = 0; column < side; column++) {
        const vertex = row * side + column;
        writeSurfacePoint(control, 0, basis, column, row, positions, vertex);
        vertices[vertex * VERTEX_VALUES] = positions[2 * vertex] ?? 0;
        vertices[vertex * VERTEX_VALUES + 1] = positions[2 * vertex + 1] ?? 0;
      }
    }
    sink.beginPatch(corners);
    for (let row = 0; row < level; row++) {
      for (let column = 0; column < level; column++) {
        const corner = (row * side + column) * VERTEX_VALUES;
        const right = corner + VERTEX_VALUES;
        sink.draw(vertices, corner, right, right + across);
        sink.draw(vertices, corner, right + across, corner + across);
      }
    }
  };
}

function readPatches(
  mesh: StreamedMesh,
  matrix: Matrix,
  range: MeshRange,
  visit: PatchVisit,
): (() => void) | undefined {
  const { format, components } = mesh;
  const tensor = mesh.type === 7;
  const rawComponents = format.components;
  const streamPoints = tensor ? STREAM_TO_GRID.length : BOUNDARY_POINTS;
  const sharedBits =
    (streamPoints - SHARED_POINTS) * 2 * format.bitsPerCoordinate +
    (CORNERS - SHARED_COLORS) * rawComponents * format.bitsPerComponent;
  const ownBits =
    SHARED_POINTS * 2 * format.bitsPerCoordinate +
    SHARED_COLORS * rawComponents * format.bitsPerComponent;
  const flagBytes = Math.ceil(format.bitsPerFlag / 8);
  const points = new Float64Array(2 * PATCH_POINT_VALUES);
  const raw = new Float32Array(2 * CORNERS * rawComponents);
  const control = new Float64Array(PATCH_POINT_VALUES);
  const corners = new Float64Array(CORNERS * components);
  const bytes = mesh.open();
  let problem: string | undefined;
  try {
    const records = new MeshRecords(bytes, mesh);
    const { reader } = records;
    let count = 0;
    while (records.has(flagBytes)) {
      records.seekRecord();
      const flag = reader.readFlag();
      const size = Math.ceil((format.bitsPerFlag + sharedBits + (flag === 0 ? ownBits : 0)) / 8);
      if (!records.has(size)) {
        problem = TRUNCATED_MESH;
        break;
      }
      if (flag !== 0 && count === 0) {
        problem = INVALID_MESH_FLAG;
        break;
      }
      records.seekRecord();
      reader.readFlag();
      if (flag !== 0) shareEdge(points, raw, 1, flag, rawComponents);
      for (let index = flag === 0 ? 0 : SHARED_POINTS; index < streamPoints; index++) {
        reader.readPoint(points, PATCH_POINT_VALUES + 2 * (STREAM_TO_GRID[index] ?? 0));
      }
      for (let corner = flag === 0 ? 0 : SHARED_COLORS; corner < CORNERS; corner++) {
        reader.readColor(raw, (CORNERS + corner) * rawComponents);
      }
      records.skip(size);
      if (!tensor) deriveInterior(points, PATCH_POINT_VALUES);
      for (let index = 0; index < PATCH_POINT_VALUES; index += 2) {
        const x = points[PATCH_POINT_VALUES + index] ?? 0;
        const y = points[PATCH_POINT_VALUES + index + 1] ?? 0;
        control[index] = matrix.a * x + matrix.c * y + matrix.e;
        control[index + 1] = matrix.b * x + matrix.d * y + matrix.f;
      }
      for (let corner = 0; corner < CORNERS; corner++) {
        const from = (CORNERS + corner) * rawComponents;
        writeColors(mesh, raw, from, corners, corner * components, range);
      }
      visit(control, corners);
      points.copyWithin(0, PATCH_POINT_VALUES);
      raw.copyWithin(0, CORNERS * rawComponents);
      count++;
    }
    if (problem === undefined && records.leftover > 0) problem = TRUNCATED_MESH;
  } finally {
    bytes.close();
  }
  const found = problem;
  return found === undefined ? undefined : () => bytes.report(found);
}
