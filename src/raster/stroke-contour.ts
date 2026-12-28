import { PathVerb } from './path.ts';
import { type Join, type Outline, writeJoin, writeSector } from './shape.ts';
import type { StrokeStyle } from './stroke.ts';

const MIN_WELDED_COSINE = -0.5;

export type Segments = {
  readonly closed: boolean;
  readonly x: number[];
  readonly y: number[];
  readonly dirX: number[];
  readonly dirY: number[];
  readonly length: number[];
  readonly smooth: number[];
};

type Contour = {
  readonly outline: Outline;
  readonly left: number[];
  readonly buffer: Float64Array;
  readonly style: StrokeStyle;
  readonly halfWidth: number;
  readonly sides: number;
};

type Side = 'left' | 'right';

export function addStrokeContours(
  outline: Outline,
  segments: Segments,
  style: StrokeStyle,
  halfWidth: number,
  sides: number,
  buffer: Float64Array,
  settle: () => void,
): void {
  const contour: Contour = { outline, left: [], buffer, style, halfWidth, sides };
  const count = segments.dirX.length;
  const joints = segments.closed ? count : count - 1;
  outline.verbs.push(PathVerb.move);
  if (!segments.closed) addEdge(contour, segments, 0, 0);
  for (let segment = 0; segment < joints; segment++) {
    addJoint(contour, segments, segment, (segment + 1) % count);
    settle();
  }
  if (segments.closed) {
    outline.verbs[outline.verbs.length - 1] = PathVerb.close;
    outline.verbs.push(PathVerb.move);
    pushReversed(contour);
    outline.verbs[outline.verbs.length - 1] = PathVerb.close;
    return;
  }
  const last = count - 1;
  addEdge(contour, segments, last, count);
  addCap(contour, segments, last, count, 1);
  pushReversed(contour);
  addCap(contour, segments, 0, 0, -1);
  outline.verbs[outline.verbs.length - 1] = PathVerb.close;
}

function push(contour: Contour, side: Side, x: number, y: number): void {
  if (side === 'left') {
    contour.left.push(x, y);
    return;
  }
  contour.outline.points.push(x, y);
  contour.outline.verbs.push(PathVerb.line);
}

function pushReversed(contour: Contour): void {
  const { left } = contour;
  for (let index = left.length - 2; index >= 0; index -= 2) {
    push(contour, 'right', left[index] ?? 0, left[index + 1] ?? 0);
  }
}

function addEdge(contour: Contour, segments: Segments, segment: number, vertex: number): void {
  const x = segments.x[vertex] ?? 0;
  const y = segments.y[vertex] ?? 0;
  const normalX = -(segments.dirY[segment] ?? 0) * contour.halfWidth;
  const normalY = (segments.dirX[segment] ?? 1) * contour.halfWidth;
  push(contour, 'right', x - normalX, y - normalY);
  push(contour, 'left', x + normalX, y + normalY);
}

function addJoint(contour: Contour, segments: Segments, before: number, after: number): void {
  const { buffer, halfWidth, style, sides } = contour;
  const vertex = segments.closed ? after : before + 1;
  const join: Join = {
    x: segments.x[vertex] ?? 0,
    y: segments.y[vertex] ?? 0,
    inX: segments.dirX[before] ?? 1,
    inY: segments.dirY[before] ?? 0,
    outX: segments.dirX[after] ?? 1,
    outY: segments.dirY[after] ?? 0,
    smooth: (segments.smooth[before] ?? 0) !== 0,
  };
  const { x, y, inX, inY, outX, outY } = join;
  const cross = inX * outY - inY * outX;
  const dot = inX * outX + inY * outY;
  if (cross === 0 && dot > 0) {
    addEdge(contour, segments, before, vertex);
    return;
  }
  const outerSide: Side = cross > 0 ? 'right' : 'left';
  const direction = (cross > 0 ? 1 : -1) * halfWidth;
  const enterX = inY * direction;
  const enterY = -inX * direction;
  const leaveX = outY * direction;
  const leaveY = -outX * direction;

  const count = writeJoin(buffer, join, style, halfWidth, sides);
  push(contour, outerSide, x + enterX, y + enterY);
  if (count === 0) push(contour, outerSide, x, y);
  for (let index = 2; index < count - 1; index++) {
    push(contour, outerSide, buffer[index * 2] ?? 0, buffer[index * 2 + 1] ?? 0);
  }
  push(contour, outerSide, x + leaveX, y + leaveY);

  const innerSide: Side = cross > 0 ? 'left' : 'right';
  const shortest = Math.min(segments.length[before] ?? 0, segments.length[after] ?? 0);
  const inset = (halfWidth * Math.abs(cross)) / (1 + dot);
  if (dot >= MIN_WELDED_COSINE && inset <= shortest / 2) {
    const share = 1 / (1 + dot);
    push(contour, innerSide, x - (enterX + leaveX) * share, y - (enterY + leaveY) * share);
    return;
  }
  push(contour, innerSide, x - enterX, y - enterY);
  push(contour, innerSide, x, y);
  push(contour, innerSide, x - leaveX, y - leaveY);
}

function addCap(
  contour: Contour,
  segments: Segments,
  segment: number,
  vertex: number,
  outward: 1 | -1,
): void {
  const { buffer, halfWidth, sides, style } = contour;
  if (style.cap === 'butt') return;
  const x = segments.x[vertex] ?? 0;
  const y = segments.y[vertex] ?? 0;
  const dirX = (segments.dirX[segment] ?? 1) * outward;
  const dirY = (segments.dirY[segment] ?? 0) * outward;
  if (style.cap === 'round') {
    const count = writeSector(buffer, x, y, halfWidth, dirY, -dirX, Math.PI, sides);
    for (let index = 2; index < count - 1; index++) {
      push(contour, 'right', buffer[index * 2] ?? 0, buffer[index * 2 + 1] ?? 0);
    }
    return;
  }
  const aheadX = x + dirX * halfWidth;
  const aheadY = y + dirY * halfWidth;
  push(contour, 'right', aheadX + dirY * halfWidth, aheadY - dirX * halfWidth);
  push(contour, 'right', aheadX - dirY * halfWidth, aheadY + dirX * halfWidth);
}
