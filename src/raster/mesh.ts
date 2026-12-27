import { RasterError } from './raster-error.ts';

export type Triangles = {
  readonly positions: Float64Array;
  readonly indices: Int32Array;
  readonly groups?: TriangleGroups | undefined;
};

type TriangleGroups = {
  readonly trianglesPerGroup: number;
  readonly parameters: Float32Array;
};

export type MeshCoverage = {
  readonly owners: Int32Array;
  readonly parameters: Float32Array;
};

export type PixelWindow = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export type WorkBudget = {
  remaining: number;
};

const EDGE_TOLERANCE_PIXELS = 1e-7;
const MINIMUM_DOUBLE_AREA = 1e-12;
const PARAMETER_TOLERANCE = 1e-6;

export function chargeWork(budget: WorkBudget, amount: number): void {
  budget.remaining -= amount;
  if (budget.remaining < 0) {
    throw new RasterError('Las mallas superan el presupuesto de píxeles de la página');
  }
}

export function rasterizeTriangles(
  triangles: Triangles,
  window: PixelWindow,
  budget: WorkBudget,
): MeshCoverage {
  const width = Math.max(0, window.right - window.left);
  const height = Math.max(0, window.bottom - window.top);
  chargeWork(budget, width * height);
  const owners = new Int32Array(width * height).fill(-1);
  const { positions, indices, groups } = triangles;
  const parameters = new Float32Array(groups === undefined ? 0 : owners.length * 2);
  const coverage = { owners, parameters };
  for (let triangle = 0; triangle * 3 < indices.length; triangle++) {
    const a = 2 * (indices[3 * triangle] ?? 0);
    const b = 2 * (indices[3 * triangle + 1] ?? 0);
    const c = 2 * (indices[3 * triangle + 2] ?? 0);
    const ax = positions[a] ?? 0;
    const ay = positions[a + 1] ?? 0;
    const bx = positions[b] ?? 0;
    const by = positions[b + 1] ?? 0;
    const cx = positions[c] ?? 0;
    const cy = positions[c + 1] ?? 0;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!(Math.abs(area) > MINIMUM_DOUBLE_AREA)) continue;
    const left = Math.max(window.left, Math.ceil(Math.min(ax, bx, cx) - 0.5));
    const right = Math.min(window.right, Math.floor(Math.max(ax, bx, cx) - 0.5) + 1);
    const top = Math.max(window.top, Math.ceil(Math.min(ay, by, cy) - 0.5));
    const bottom = Math.min(window.bottom, Math.floor(Math.max(ay, by, cy) - 0.5) + 1);
    chargeWork(budget, 1 + Math.max(0, right - left) * Math.max(0, bottom - top));
    const sign = area > 0 ? 1 : -1;
    const slackAb = -EDGE_TOLERANCE_PIXELS * Math.hypot(bx - ax, by - ay);
    const slackBc = -EDGE_TOLERANCE_PIXELS * Math.hypot(cx - bx, cy - by);
    const slackCa = -EDGE_TOLERANCE_PIXELS * Math.hypot(ax - cx, ay - cy);
    const groupStart = triangle - (triangle % (groups?.trianglesPerGroup ?? 1));
    for (let row = top; row < bottom; row++) {
      const y = row + 0.5;
      const start = (row - window.top) * width - window.left;
      for (let column = left; column < right; column++) {
        const x = column + 0.5;
        const edgeAb = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
        if (sign * edgeAb < slackAb) continue;
        const edgeBc = (cx - bx) * (y - by) - (cy - by) * (x - bx);
        if (sign * edgeBc < slackBc) continue;
        const edgeCa = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
        if (sign * edgeCa < slackCa) continue;
        const pixel = start + column;
        if (groups !== undefined) {
          const u = parameterAt(groups, a, b, c, edgeBc, edgeCa, edgeAb, 0) / area;
          const v = parameterAt(groups, a, b, c, edgeBc, edgeCa, edgeAb, 1) / area;
          if ((owners[pixel] ?? -1) >= groupStart && isHidden(parameters, pixel, u, v)) continue;
          parameters[2 * pixel] = u;
          parameters[2 * pixel + 1] = v;
        }
        owners[pixel] = triangle;
      }
    }
  }
  return coverage;
}

function parameterAt(
  groups: TriangleGroups,
  a: number,
  b: number,
  c: number,
  weightA: number,
  weightB: number,
  weightC: number,
  axis: number,
): number {
  const { parameters } = groups;
  return (
    weightA * (parameters[a + axis] ?? 0) +
    weightB * (parameters[b + axis] ?? 0) +
    weightC * (parameters[c + axis] ?? 0)
  );
}

function isHidden(parameters: Float32Array, pixel: number, u: number, v: number): boolean {
  const above = v - (parameters[2 * pixel + 1] ?? 0);
  if (above < -PARAMETER_TOLERANCE) return true;
  return above <= PARAMETER_TOLERANCE && u <= (parameters[2 * pixel] ?? 0);
}

export function interpolateTriangle(
  triangles: Triangles,
  values: Float32Array,
  triangle: number,
  x: number,
  y: number,
  out: Float64Array,
): void {
  const { positions, indices } = triangles;
  const a = indices[3 * triangle] ?? 0;
  const b = indices[3 * triangle + 1] ?? 0;
  const c = indices[3 * triangle + 2] ?? 0;
  const ax = positions[2 * a] ?? 0;
  const ay = positions[2 * a + 1] ?? 0;
  const abx = (positions[2 * b] ?? 0) - ax;
  const aby = (positions[2 * b + 1] ?? 0) - ay;
  const acx = (positions[2 * c] ?? 0) - ax;
  const acy = (positions[2 * c + 1] ?? 0) - ay;
  const area = abx * acy - aby * acx;
  const weightB = ((x - ax) * acy - (y - ay) * acx) / area;
  const weightC = (abx * (y - ay) - aby * (x - ax)) / area;
  const weightA = 1 - weightB - weightC;
  const count = out.length;
  for (let index = 0; index < count; index++) {
    out[index] =
      weightA * (values[a * count + index] ?? 0) +
      weightB * (values[b * count + index] ?? 0) +
      weightC * (values[c * count + index] ?? 0);
  }
}
