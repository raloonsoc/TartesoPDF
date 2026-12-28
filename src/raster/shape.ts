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

export function addJoin(
  outline: Outline,
  join: Join,
  style: StrokeStyle,
  halfWidth: number,
  sides: number,
  buffer: Float64Array,
): void {
  const count = writeJoin(buffer, join, style, halfWidth, sides);
  if (count > 0) addPolygon(outline, buffer, count);
}

export function writeJoin(
  buffer: Float64Array,
  { x, y, inX, inY, outX, outY, smooth }: Join,
  style: StrokeStyle,
  halfWidth: number,
  sides: number,
): number {
  const cross = inX * outY - inY * outX;
  const dot = inX * outX + inY * outY;
  const direction = cross > 0 ? 1 : -1;
  const outerInX = direction * inY;
  const outerInY = -direction * inX;
  if (smooth || style.join === 'round') {
    if (cross === 0 && dot > 0) return 0;
    const sweep = direction * Math.acos(Math.max(-1, Math.min(1, dot)));
    return writeSector(buffer, x, y, halfWidth, outerInX, outerInY, sweep, sides);
  }
  if (cross === 0) return 0;
  const outerOutX = direction * outY;
  const outerOutY = -direction * outX;
  buffer[0] = x;
  buffer[1] = y;
  buffer[2] = x + outerInX * halfWidth;
  buffer[3] = y + outerInY * halfWidth;
  let count = 2;
  const cosine = Math.sqrt(Math.max(0, (1 + dot) / 2));
  const denominator = 1 + dot;
  if (style.join === 'miter' && denominator > 0 && 1 <= style.miterLimit * cosine) {
    const factor = halfWidth / denominator;
    const miterX = x + (outerInX + outerOutX) * factor;
    const miterY = y + (outerInY + outerOutY) * factor;
    if (Number.isFinite(miterX) && Number.isFinite(miterY)) {
      buffer[4] = miterX;
      buffer[5] = miterY;
      count = 3;
    }
  }
  buffer[count * 2] = x + outerOutX * halfWidth;
  buffer[count * 2 + 1] = y + outerOutY * halfWidth;
  return count + 1;
}

export function writeSector(
  buffer: Float64Array,
  centerX: number,
  centerY: number,
  radius: number,
  startX: number,
  startY: number,
  sweep: number,
  sides: number,
): number {
  if (sweep === 0) return 0;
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
  return segments + 2;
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
