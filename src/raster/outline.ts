import { normalizeVertices, type Subpath } from './flatten.ts';
import type { Matrix } from './path.ts';
import {
  addCircle,
  addJoin,
  addOrientedSquare,
  circleSides,
  MAX_POLYGON_VERTICES,
  type Join,
  type Outline,
} from './shape.ts';
import type { StrokeStyle } from './stroke.ts';
import { addStrokeContours, type Segments } from './stroke-contour.ts';

export function transformSubpaths(subpaths: readonly Subpath[], matrix: Matrix): Subpath[] {
  const { a, b, c, d, e, f } = matrix;
  const output: Subpath[] = [];
  for (const subpath of subpaths) {
    const points: number[] = [];
    for (let index = 0; index + 1 < subpath.points.length; index += 2) {
      const x = subpath.points[index] ?? 0;
      const y = subpath.points[index + 1] ?? 0;
      points.push(a * x + c * y + e, b * x + d * y + f);
    }
    let directionX = subpath.directionX;
    let directionY = subpath.directionY;
    if (subpath.zeroLengthDash) {
      const transformedX = a * directionX + c * directionY;
      const transformedY = b * directionX + d * directionY;
      const length = Math.hypot(transformedX, transformedY);
      if (Number.isFinite(length) && length > 0) {
        directionX = transformedX / length;
        directionY = transformedY / length;
      } else {
        directionX = 1;
        directionY = 0;
      }
    }
    output.push({
      points,
      smooth: new Uint8Array(subpath.smooth),
      closed: subpath.closed,
      hasSegment: subpath.hasSegment,
      zeroLengthDash: subpath.zeroLengthDash,
      directionX,
      directionY,
    });
  }
  return output;
}

export function transformJoins(joins: readonly Join[], matrix: Matrix): Join[] {
  const { a, b, c, d, e, f } = matrix;
  return joins.map(({ x, y, inX, inY, outX, outY, smooth }) => {
    const incoming = Math.hypot(a * inX + c * inY, b * inX + d * inY) || 1;
    const outgoing = Math.hypot(a * outX + c * outY, b * outX + d * outY) || 1;
    return {
      x: a * x + c * y + e,
      y: b * x + d * y + f,
      inX: (a * inX + c * inY) / incoming,
      inY: (b * inX + d * inY) / incoming,
      outX: (a * outX + c * outY) / outgoing,
      outY: (b * outX + d * outY) / outgoing,
      smooth,
    };
  });
}

export function buildOutline(
  subpaths: readonly Subpath[],
  halfWidth: number,
  style: StrokeStyle,
  radiusPx: number,
  joins: readonly Join[] = [],
  charge?: (verbs: number) => void,
): Outline {
  const outline: Outline = { verbs: [], points: [] };
  const buffer = new Float64Array(MAX_POLYGON_VERTICES * 2);
  const sides = circleSides(radiusPx);
  let charged = 0;
  const settle = (): void => {
    if (charge === undefined) return;
    charge(outline.verbs.length - charged);
    charged = outline.verbs.length;
  };
  for (const subpath of subpaths) {
    buildSubpathOutline(outline, subpath, halfWidth, style, sides, buffer, settle);
    settle();
  }
  for (const join of joins) {
    addJoin(outline, join, style, halfWidth, sides, buffer);
    settle();
  }
  return outline;
}

function buildSubpathOutline(
  outline: Outline,
  subpath: Subpath,
  halfWidth: number,
  style: StrokeStyle,
  sides: number,
  buffer: Float64Array,
  settle: () => void,
): void {
  if (subpath.zeroLengthDash) {
    const vertices = normalizeVertices(subpath.points, subpath.smooth, false);
    const pointX = vertices.x[0];
    const pointY = vertices.y[0];
    if (pointX === undefined || pointY === undefined) return;
    if (style.cap === 'round') {
      addCircle(outline, pointX, pointY, halfWidth, sides, buffer);
    } else if (style.cap === 'square') {
      addOrientedSquare(
        outline,
        pointX,
        pointY,
        subpath.directionX,
        subpath.directionY,
        halfWidth,
        buffer,
      );
    }
    return;
  }

  if (!subpath.hasSegment) return;
  const vertices = normalizeVertices(subpath.points, subpath.smooth, subpath.closed);
  const vertexCount = vertices.x.length;
  if (vertexCount === 0) return;
  if (vertexCount === 1) {
    if (style.cap === 'round')
      addCircle(outline, vertices.x[0] ?? 0, vertices.y[0] ?? 0, halfWidth, sides, buffer);
    return;
  }

  const closed = subpath.closed;
  const segmentCount = closed ? vertexCount : vertexCount - 1;
  const segments: Segments = { closed, x: [], y: [], dirX: [], dirY: [], length: [], smooth: [] };
  for (let segment = 0; segment < segmentCount; segment++) {
    const endVertex = closed ? (segment + 1) % vertexCount : segment + 1;
    const x = vertices.x[segment] ?? 0;
    const y = vertices.y[segment] ?? 0;
    const dx = (vertices.x[endVertex] ?? 0) - x;
    const dy = (vertices.y[endVertex] ?? 0) - y;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || !(length > 0)) return;
    segments.x.push(x);
    segments.y.push(y);
    segments.dirX.push(dx / length);
    segments.dirY.push(dy / length);
    segments.length.push(length);
    segments.smooth.push(vertices.smooth[endVertex] ?? 0);
  }
  if (!closed) {
    segments.x.push(vertices.x[vertexCount - 1] ?? 0);
    segments.y.push(vertices.y[vertexCount - 1] ?? 0);
  }
  addStrokeContours(outline, segments, style, halfWidth, sides, buffer, settle);
}
