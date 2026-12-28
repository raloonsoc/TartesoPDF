import { PathVerb } from './path.ts';
import type { StrokeStyle } from './stroke.ts';

export type Turn = {
  readonly inX: number;
  readonly inY: number;
  readonly outX: number;
  readonly outY: number;
  readonly smooth: boolean;
};

export type Join = Turn & {
  readonly x: number;
  readonly y: number;
};

export type Outline = {
  readonly verbs: number[];
  readonly points: number[];
};

const MIN_ROUND_SIDES = 8;
const MAX_ROUND_SIDES = 128;
export const MAX_POLYGON_VERTICES = MAX_ROUND_SIDES;
const ROUND_TOLERANCE_PX = 0.02;
const FULL_TURN = Math.PI * 2;
const SQUARE_VERBS = 5;
const SECTOR_EXTRA_VERBS = 3;

export function circleSides(radiusPx: number): number {
  if (!(radiusPx > ROUND_TOLERANCE_PX)) return MIN_ROUND_SIDES;
  const angle = 2 * Math.acos(1 - ROUND_TOLERANCE_PX / radiusPx);
  if (!(angle > 0)) return MAX_ROUND_SIDES;
  const sides = Math.ceil(FULL_TURN / angle);
  return Math.min(MAX_ROUND_SIDES, Math.max(MIN_ROUND_SIDES, sides));
}

export function dotVerbs(cap: StrokeStyle['cap'], sides: number): number {
  if (cap === 'butt') return 0;
  return cap === 'square' ? SQUARE_VERBS : sides + 1;
}

export function dashVerbs(cap: StrokeStyle['cap'], sides: number): number {
  if (cap === 'butt') return SQUARE_VERBS;
  if (cap === 'square') return 3 * SQUARE_VERBS;
  return SQUARE_VERBS + 2 * (Math.ceil(sides / 2) + SECTOR_EXTRA_VERBS);
}

export function vertexVerbs(turn: Turn, join: StrokeStyle['join'], sides: number): number {
  const { inX, inY, outX, outY, smooth } = turn;
  const cross = inX * outY - inY * outX;
  const dot = Math.max(-1, Math.min(1, inX * outX + inY * outY));
  if (!smooth && join !== 'round') return cross === 0 ? SQUARE_VERBS : 2 * SQUARE_VERBS;
  if (cross === 0 && dot > 0) return SQUARE_VERBS;
  const segments = Math.max(1, Math.ceil((Math.acos(dot) * sides) / FULL_TURN));
  return SQUARE_VERBS + segments + SECTOR_EXTRA_VERBS;
}

export function addSegmentRectangle(
  outline: Outline,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  dirX: number,
  dirY: number,
  halfWidth: number,
  buffer: Float64Array,
): void {
  const normalX = -dirY * halfWidth;
  const normalY = dirX * halfWidth;
  buffer[0] = x0 + normalX;
  buffer[1] = y0 + normalY;
  buffer[2] = x1 + normalX;
  buffer[3] = y1 + normalY;
  buffer[4] = x1 - normalX;
  buffer[5] = y1 - normalY;
  buffer[6] = x0 - normalX;
  buffer[7] = y0 - normalY;
  addPolygon(outline, buffer, 4);
}

export function addJoin(
  outline: Outline,
  vertexX: number,
  vertexY: number,
  inX: number,
  inY: number,
  outX: number,
  outY: number,
  smooth: boolean,
  style: StrokeStyle,
  halfWidth: number,
  sides: number,
  buffer: Float64Array,
): void {
  const cross = inX * outY - inY * outX;
  const dot = inX * outX + inY * outY;
  if (smooth || style.join === 'round') {
    addRoundJoin(outline, vertexX, vertexY, inX, inY, cross, dot, halfWidth, sides, buffer);
    return;
  }
  if (cross === 0) return;
  const direction = cross > 0 ? 1 : -1;
  const outerInX = direction > 0 ? inY : -inY;
  const outerInY = direction > 0 ? -inX : inX;
  const outerOutX = direction > 0 ? outY : -outY;
  const outerOutY = direction > 0 ? -outX : outX;
  const cornerAX = vertexX + outerInX * halfWidth;
  const cornerAY = vertexY + outerInY * halfWidth;
  const cornerBX = vertexX + outerOutX * halfWidth;
  const cornerBY = vertexY + outerOutY * halfWidth;
  if (style.join === 'bevel') {
    addTriangle(outline, vertexX, vertexY, cornerAX, cornerAY, cornerBX, cornerBY, buffer);
    return;
  }
  const cosine = Math.sqrt(Math.max(0, (1 + dot) / 2));
  const ratio = cosine > 0 ? 1 / cosine : Number.POSITIVE_INFINITY;
  const denominator = 1 + dot;
  if (!(ratio <= style.miterLimit) || !(denominator > 0)) {
    addTriangle(outline, vertexX, vertexY, cornerAX, cornerAY, cornerBX, cornerBY, buffer);
    return;
  }
  const factor = halfWidth / denominator;
  const miterX = vertexX + (outerInX + outerOutX) * factor;
  const miterY = vertexY + (outerInY + outerOutY) * factor;
  if (!Number.isFinite(miterX) || !Number.isFinite(miterY)) {
    addTriangle(outline, vertexX, vertexY, cornerAX, cornerAY, cornerBX, cornerBY, buffer);
    return;
  }
  addQuad(
    outline,
    vertexX,
    vertexY,
    cornerAX,
    cornerAY,
    miterX,
    miterY,
    cornerBX,
    cornerBY,
    buffer,
  );
}

function addRoundJoin(
  outline: Outline,
  vertexX: number,
  vertexY: number,
  inX: number,
  inY: number,
  cross: number,
  dot: number,
  halfWidth: number,
  sides: number,
  buffer: Float64Array,
): void {
  if (cross === 0 && dot > 0) return;
  const direction = cross > 0 ? 1 : -1;
  const startX = direction > 0 ? inY : -inY;
  const startY = direction > 0 ? -inX : inX;
  const clampedDot = Math.max(-1, Math.min(1, dot));
  const sweep = direction * Math.acos(clampedDot);
  addSector(outline, vertexX, vertexY, halfWidth, startX, startY, sweep, sides, buffer);
}

function addSector(
  outline: Outline,
  centerX: number,
  centerY: number,
  radius: number,
  startX: number,
  startY: number,
  sweep: number,
  sides: number,
  buffer: Float64Array,
): void {
  if (sweep === 0) return;
  const segments = Math.max(1, Math.ceil((Math.abs(sweep) * sides) / FULL_TURN));
  const startAngle = Math.atan2(startY, startX);
  const step = sweep / segments;
  buffer[0] = centerX;
  buffer[1] = centerY;
  for (let index = 0; index <= segments; index++) {
    const angle = startAngle + step * index;
    buffer[(index + 1) * 2] = centerX + radius * Math.cos(angle);
    buffer[(index + 1) * 2 + 1] = centerY + radius * Math.sin(angle);
  }
  addPolygon(outline, buffer, segments + 2);
}

export function addCaps(
  outline: Outline,
  startX: number,
  startY: number,
  startDirX: number,
  startDirY: number,
  endX: number,
  endY: number,
  endDirX: number,
  endDirY: number,
  cap: StrokeStyle['cap'],
  halfWidth: number,
  sides: number,
  buffer: Float64Array,
): void {
  if (cap === 'butt') return;
  if (cap === 'round') {
    addSector(outline, startX, startY, halfWidth, -startDirY, startDirX, Math.PI, sides, buffer);
    addSector(outline, endX, endY, halfWidth, endDirY, -endDirX, Math.PI, sides, buffer);
    return;
  }
  addSquareCap(outline, startX, startY, -startDirX, -startDirY, halfWidth, buffer);
  addSquareCap(outline, endX, endY, endDirX, endDirY, halfWidth, buffer);
}

function addSquareCap(
  outline: Outline,
  x: number,
  y: number,
  outwardX: number,
  outwardY: number,
  halfWidth: number,
  buffer: Float64Array,
): void {
  const normalX = -outwardY * halfWidth;
  const normalY = outwardX * halfWidth;
  const offsetX = outwardX * halfWidth;
  const offsetY = outwardY * halfWidth;
  buffer[0] = x + normalX;
  buffer[1] = y + normalY;
  buffer[2] = x - normalX;
  buffer[3] = y - normalY;
  buffer[4] = x + offsetX - normalX;
  buffer[5] = y + offsetY - normalY;
  buffer[6] = x + offsetX + normalX;
  buffer[7] = y + offsetY + normalY;
  addPolygon(outline, buffer, 4);
}

export function addOrientedSquare(
  outline: Outline,
  x: number,
  y: number,
  directionX: number,
  directionY: number,
  halfWidth: number,
  buffer: Float64Array,
): void {
  const length = Math.hypot(directionX, directionY);
  const tangentX = Number.isFinite(length) && length > 0 ? directionX / length : 1;
  const tangentY = Number.isFinite(length) && length > 0 ? directionY / length : 0;
  const alongX = tangentX * halfWidth;
  const alongY = tangentY * halfWidth;
  const normalX = -tangentY * halfWidth;
  const normalY = tangentX * halfWidth;
  buffer[0] = x + alongX + normalX;
  buffer[1] = y + alongY + normalY;
  buffer[2] = x + alongX - normalX;
  buffer[3] = y + alongY - normalY;
  buffer[4] = x - alongX - normalX;
  buffer[5] = y - alongY - normalY;
  buffer[6] = x - alongX + normalX;
  buffer[7] = y - alongY + normalY;
  addPolygon(outline, buffer, 4);
}

function addTriangle(
  outline: Outline,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  buffer: Float64Array,
): void {
  buffer[0] = x0;
  buffer[1] = y0;
  buffer[2] = x1;
  buffer[3] = y1;
  buffer[4] = x2;
  buffer[5] = y2;
  addPolygon(outline, buffer, 3);
}

function addQuad(
  outline: Outline,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  buffer: Float64Array,
): void {
  buffer[0] = x0;
  buffer[1] = y0;
  buffer[2] = x1;
  buffer[3] = y1;
  buffer[4] = x2;
  buffer[5] = y2;
  buffer[6] = x3;
  buffer[7] = y3;
  addPolygon(outline, buffer, 4);
}

export function addCircle(
  outline: Outline,
  centerX: number,
  centerY: number,
  radius: number,
  sides: number,
  buffer: Float64Array,
): void {
  for (let index = 0; index < sides; index++) {
    const angle = (index / sides) * FULL_TURN;
    buffer[index * 2] = centerX + radius * Math.cos(angle);
    buffer[index * 2 + 1] = centerY + radius * Math.sin(angle);
  }
  addPolygon(outline, buffer, sides);
}

function addPolygon(outline: Outline, buffer: Float64Array, count: number): void {
  let area = 0;
  for (let index = 0; index < count; index++) {
    const next = index + 1 === count ? 0 : index + 1;
    const x = buffer[index * 2] ?? 0;
    const y = buffer[index * 2 + 1] ?? 0;
    const nextX = buffer[next * 2] ?? 0;
    const nextY = buffer[next * 2 + 1] ?? 0;
    area += x * nextY - nextX * y;
  }
  if (area === 0 || !Number.isFinite(area)) return;
  const verbs = outline.verbs;
  const points = outline.points;
  verbs.push(PathVerb.move);
  if (area > 0) {
    points.push(buffer[0] ?? 0, buffer[1] ?? 0);
    for (let index = 1; index < count; index++) {
      verbs.push(PathVerb.line);
      points.push(buffer[index * 2] ?? 0, buffer[index * 2 + 1] ?? 0);
    }
  } else {
    const last = count - 1;
    points.push(buffer[last * 2] ?? 0, buffer[last * 2 + 1] ?? 0);
    for (let index = last - 1; index >= 0; index--) {
      verbs.push(PathVerb.line);
      points.push(buffer[index * 2] ?? 0, buffer[index * 2 + 1] ?? 0);
    }
  }
  verbs.push(PathVerb.close);
}
