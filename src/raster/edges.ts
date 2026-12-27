import type { Edges } from './edge-list.ts';
import { FLATTEN_TOLERANCE_PX, flattenPath } from './flatten.ts';
import type { Path } from './path.ts';

export function buildPathEdges(
  path: Path,
  height: number,
  chargeExpansion?: (extra: number) => void,
): Edges {
  const subpaths = flattenPath(path, FLATTEN_TOLERANCE_PX, chargeExpansion);
  let count = 0;
  for (const subpath of subpaths) {
    const points = subpath.points;
    const pointCount = points.length / 2;
    if (pointCount < 3) continue;
    for (let index = 0; index < pointCount; index++) {
      const next = index + 1 === pointCount ? 0 : index + 1;
      if (isFillableEdge(points, index, next, height)) count++;
    }
  }
  if (count === 0) {
    return {
      x0: new Float64Array(0),
      y0: new Float64Array(0),
      x1: new Float64Array(0),
      y1: new Float64Array(0),
      direction: new Int8Array(0),
      count: 0,
    };
  }

  const x0 = new Float64Array(count);
  const y0 = new Float64Array(count);
  const x1 = new Float64Array(count);
  const y1 = new Float64Array(count);
  const direction = new Int8Array(count);
  let edgeIndex = 0;
  for (const subpath of subpaths) {
    const points = subpath.points;
    const pointCount = points.length / 2;
    if (pointCount < 3) continue;
    for (let index = 0; index < pointCount; index++) {
      const next = index + 1 === pointCount ? 0 : index + 1;
      if (!isFillableEdge(points, index, next, height)) continue;
      const startX = points[index * 2] ?? 0;
      const startY = points[index * 2 + 1] ?? 0;
      const endX = points[next * 2] ?? 0;
      const endY = points[next * 2 + 1] ?? 0;
      if (startY < endY) {
        x0[edgeIndex] = startX;
        y0[edgeIndex] = startY;
        x1[edgeIndex] = endX;
        y1[edgeIndex] = endY;
        direction[edgeIndex] = 1;
      } else {
        x0[edgeIndex] = endX;
        y0[edgeIndex] = endY;
        x1[edgeIndex] = startX;
        y1[edgeIndex] = startY;
        direction[edgeIndex] = -1;
      }
      edgeIndex++;
    }
  }
  return { x0, y0, x1, y1, direction, count };
}

function isFillableEdge(
  points: readonly number[],
  start: number,
  end: number,
  height: number,
): boolean {
  const x0 = points[start * 2] ?? 0;
  const y0 = points[start * 2 + 1] ?? 0;
  const x1 = points[end * 2] ?? 0;
  const y1 = points[end * 2 + 1] ?? 0;
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1)
  ) {
    return false;
  }
  if (y0 === y1) return false;
  const minimumY = Math.min(y0, y1);
  const maximumY = Math.max(y0, y1);
  if (maximumY <= 0 || minimumY >= height) return false;
  return true;
}
