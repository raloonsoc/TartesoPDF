import type { Edges } from './band.ts';
import { fillEdges } from './coverage.ts';
import { FLATTEN_TOLERANCE_PX, flattenPath } from './flatten.ts';
import type { Path } from './path.ts';
import { RasterError } from './raster-error.ts';
import { type Color, type Surface, validateColor } from './surface.ts';

export type FillRule = 'nonzero' | 'even-odd';

export function fillPath(surface: Surface, path: Path, rule: FillRule, color: Color): void {
  validateColor(color);
  if (rule !== 'nonzero' && rule !== 'even-odd') {
    throw new RasterError(`Regla de relleno desconocida: ${String(rule)}`);
  }
  const subpaths = flattenPath(path, FLATTEN_TOLERANCE_PX);
  const { width, height } = surface;

  let count = 0;
  for (const subpath of subpaths) {
    const points = subpath.points;
    const pointCount = points.length / 2;
    if (pointCount < 3) continue;
    for (let index = 0; index < pointCount; index++) {
      const next = index + 1 === pointCount ? 0 : index + 1;
      if (isFillableEdge(points, index, next, width, height)) count++;
    }
  }
  if (count === 0) return;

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
      if (!isFillableEdge(points, index, next, width, height)) continue;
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

  const edges: Edges = { x0, y0, x1, y1, direction, count };
  fillEdges(surface, edges, rule === 'even-odd', color);
}

function isFillableEdge(
  points: readonly number[],
  start: number,
  end: number,
  width: number,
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
  const minimumX = Math.min(x0, x1);
  if (minimumX >= width) return false;
  return true;
}
