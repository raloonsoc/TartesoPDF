import { type Outline, PathVerb } from './outline.ts';

const COORDINATES = 2;
const MITER_LIMIT = 2;
const MIN_SPREAD = 2 / MITER_LIMIT ** 2;
const ROOM_SHARE = 0.5;
const MIN_KEPT_AREA = 0.25;
const MAX_ATTEMPTS = 6;
const COINCIDENCE = 1e-9;

const VERB_POINTS: Readonly<Record<number, number>> = {
  [PathVerb.move]: 1,
  [PathVerb.line]: 1,
  [PathVerb.quadratic]: 2,
  [PathVerb.cubic]: 3,
  [PathVerb.close]: 0,
};

type Contour = {
  readonly start: number;
  readonly end: number;
};

function contoursOf(verbs: Uint8Array): Contour[] {
  const contours: Contour[] = [];
  let start = 0;
  let end = 0;
  for (const verb of verbs) {
    if (verb === PathVerb.move && end > start) {
      contours.push({ start, end });
      start = end;
    }
    end += VERB_POINTS[verb] ?? 0;
  }
  if (end > start) contours.push({ start, end });
  return contours;
}

type Ring = {
  readonly vertices: Int32Array;
  readonly owners: Int32Array;
  readonly area: number;
  readonly perimeter: number;
};

function coincide(points: Float64Array, first: number, second: number): boolean {
  const x = (points[first * COORDINATES] ?? 0) - (points[second * COORDINATES] ?? 0);
  const y = (points[first * COORDINATES + 1] ?? 0) - (points[second * COORDINATES + 1] ?? 0);
  return Math.abs(x) <= COINCIDENCE && Math.abs(y) <= COINCIDENCE;
}

function areaOf(points: Float64Array, vertices: Int32Array): number {
  let area = 0;
  let previous = (vertices[vertices.length - 1] ?? 0) * COORDINATES;
  for (const vertex of vertices) {
    const index = vertex * COORDINATES;
    area +=
      (points[previous] ?? 0) * (points[index + 1] ?? 0) -
      (points[index] ?? 0) * (points[previous + 1] ?? 0);
    previous = index;
  }
  return area / 2;
}

function perimeterOf(points: Float64Array, vertices: Int32Array): number {
  let perimeter = 0;
  let previous = (vertices[vertices.length - 1] ?? 0) * COORDINATES;
  for (const vertex of vertices) {
    const index = vertex * COORDINATES;
    const x = (points[index] ?? 0) - (points[previous] ?? 0);
    const y = (points[index + 1] ?? 0) - (points[previous + 1] ?? 0);
    perimeter += Math.sqrt(x * x + y * y);
    previous = index;
  }
  return perimeter;
}

function ringOf(points: Float64Array, { start, end }: Contour): Ring {
  const owners = new Int32Array(end - start);
  const distinct = new Int32Array(end - start);
  let count = 0;
  for (let index = start; index < end; index++) {
    const last = distinct[count - 1];
    if (last === undefined || !coincide(points, last, index)) distinct[count++] = index;
    owners[index - start] = count - 1;
  }
  if (count > 1 && coincide(points, distinct[0] ?? 0, distinct[count - 1] ?? 0)) {
    count--;
    for (let index = owners.length - 1; owners[index] === count; index--) owners[index] = 0;
  }
  const vertices = distinct.subarray(0, count);
  return {
    vertices,
    owners,
    area: areaOf(points, vertices),
    perimeter: perimeterOf(points, vertices),
  };
}

function shiftRing(
  source: Float64Array,
  target: Float64Array,
  { start }: Contour,
  { vertices, owners }: Ring,
  distance: number,
): void {
  const count = vertices.length;
  for (let vertex = 0; vertex < count; vertex++) {
    const index = (vertices[vertex] ?? 0) * COORDINATES;
    const previous = (vertices[(vertex + count - 1) % count] ?? 0) * COORDINATES;
    const next = (vertices[(vertex + 1) % count] ?? 0) * COORDINATES;
    const x = source[index] ?? 0;
    const y = source[index + 1] ?? 0;
    let inX = x - (source[previous] ?? 0);
    let inY = y - (source[previous + 1] ?? 0);
    let outX = (source[next] ?? 0) - x;
    let outY = (source[next + 1] ?? 0) - y;
    const inLength = Math.sqrt(inX * inX + inY * inY);
    const outLength = Math.sqrt(outX * outX + outY * outY);
    inX /= inLength;
    inY /= inLength;
    outX /= outLength;
    outY /= outLength;
    const scale = distance / Math.max(1 + inX * outX + inY * outY, MIN_SPREAD);
    target[index] = x + (inY + outY) * scale;
    target[index + 1] = y - (inX + outX) * scale;
  }
  for (let offset = 0; offset < owners.length; offset++) {
    const owner = (vertices[owners[offset] ?? 0] ?? 0) * COORDINATES;
    const index = (start + offset) * COORDINATES;
    target[index] = target[owner] ?? 0;
    target[index + 1] = target[owner + 1] ?? 0;
  }
}

function emboldenContour(
  source: Float64Array,
  target: Float64Array,
  contour: Contour,
  ring: Ring,
  distance: number,
): void {
  const { area, perimeter, vertices } = ring;
  if (Math.abs(area) <= perimeter * COINCIDENCE) return;
  const shrinks = distance * area < 0;
  const room = (ROOM_SHARE * Math.abs(area)) / perimeter;
  let applied = shrinks ? Math.sign(distance) * Math.min(Math.abs(distance), room) : distance;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    shiftRing(source, target, contour, ring, applied);
    if (areaOf(target, vertices) / area >= MIN_KEPT_AREA) return;
    applied /= 2;
  }
  const first = contour.start * COORDINATES;
  target.set(source.subarray(first, contour.end * COORDINATES), first);
}

export function emboldenOutline(
  outline: Outline,
  stroke: number,
  perimeterBudget = Number.POSITIVE_INFINITY,
): Outline {
  if (stroke === 0) return outline;
  const source = outline.points;
  const contours = contoursOf(outline.verbs);
  const rings = contours.map((contour) => ringOf(source, contour));
  const total = rings.reduce((sum, ring) => sum + ring.area, 0);
  if (total === 0) return outline;
  const perimeter = rings.reduce((sum, ring) => sum + ring.perimeter, 0);
  const share = stroke > 0 ? Math.min(1, perimeterBudget / perimeter) : 1;
  const distance = ((stroke * share) / 2) * Math.sign(total);
  const points = source.slice();
  for (const [index, contour] of contours.entries()) {
    const ring = rings[index];
    if (ring !== undefined) emboldenContour(source, points, contour, ring, distance);
  }
  return { verbs: outline.verbs, points };
}
