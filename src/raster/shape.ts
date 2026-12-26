import { PathVerb } from './path.ts';
import type { StrokeStyle } from './stroke.ts';

export type Outline = {
  readonly verbs: number[];
  readonly points: number[];
};

export const MAX_POLYGON_VERTICES = 128;
const ROUND_SEGMENTS = MAX_POLYGON_VERTICES;
const FULL_TURN = Math.PI * 2;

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
  buffer: Float64Array,
): void {
  let join = style.join;
  if (smooth && join === 'miter') join = 'bevel';
  if (join === 'round') {
    addCircle(outline, vertexX, vertexY, halfWidth, buffer);
    return;
  }
  const cross = inX * outY - inY * outX;
  if (cross === 0) return;
  let outerInX: number;
  let outerInY: number;
  let outerOutX: number;
  let outerOutY: number;
  if (cross > 0) {
    outerInX = inY;
    outerInY = -inX;
    outerOutX = outY;
    outerOutY = -outX;
  } else {
    outerInX = -inY;
    outerInY = inX;
    outerOutX = -outY;
    outerOutY = outX;
  }
  const cornerAX = vertexX + outerInX * halfWidth;
  const cornerAY = vertexY + outerInY * halfWidth;
  const cornerBX = vertexX + outerOutX * halfWidth;
  const cornerBY = vertexY + outerOutY * halfWidth;
  if (join === 'bevel') {
    addTriangle(outline, vertexX, vertexY, cornerAX, cornerAY, cornerBX, cornerBY, buffer);
    return;
  }
  const dot = inX * outX + inY * outY;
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
  buffer: Float64Array,
): void {
  if (cap === 'butt') return;
  if (cap === 'round') {
    addCircle(outline, startX, startY, halfWidth, buffer);
    addCircle(outline, endX, endY, halfWidth, buffer);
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
  buffer: Float64Array,
): void {
  for (let index = 0; index < ROUND_SEGMENTS; index++) {
    const angle = (index / ROUND_SEGMENTS) * FULL_TURN;
    buffer[index * 2] = centerX + radius * Math.cos(angle);
    buffer[index * 2 + 1] = centerY + radius * Math.sin(angle);
  }
  addPolygon(outline, buffer, ROUND_SEGMENTS);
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
