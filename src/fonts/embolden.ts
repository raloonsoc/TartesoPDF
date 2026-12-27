import { type Outline, PathVerb } from './outline.ts';

const COORDINATES = 2;
const MITER_LIMIT = 2;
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

function signedArea(points: Float64Array, { start, end }: Contour): number {
  let area = 0;
  let previous = (end - 1) * COORDINATES;
  for (let index = start * COORDINATES; index < end * COORDINATES; index += COORDINATES) {
    area +=
      (points[previous] ?? 0) * (points[index + 1] ?? 0) -
      (points[index] ?? 0) * (points[previous + 1] ?? 0);
    previous = index;
  }
  return area;
}

function coincide(points: Float64Array, first: number, second: number): boolean {
  const x = (points[first * COORDINATES] ?? 0) - (points[second * COORDINATES] ?? 0);
  const y = (points[first * COORDINATES + 1] ?? 0) - (points[second * COORDINATES + 1] ?? 0);
  return Math.abs(x) <= COINCIDENCE && Math.abs(y) <= COINCIDENCE;
}

function neighbour(
  points: Float64Array,
  contour: Contour,
  index: number,
  step: 1 | -1,
): number | undefined {
  const length = contour.end - contour.start;
  for (let distance = 1; distance < length; distance++) {
    const offset = (index - contour.start + step * distance + length) % length;
    const candidate = contour.start + offset;
    if (!coincide(points, index, candidate)) return candidate;
  }
  return undefined;
}

function direction(points: Float64Array, from: number, to: number): readonly [number, number] {
  const x = (points[to * COORDINATES] ?? 0) - (points[from * COORDINATES] ?? 0);
  const y = (points[to * COORDINATES + 1] ?? 0) - (points[from * COORDINATES + 1] ?? 0);
  const length = Math.hypot(x, y);
  return [x / length, y / length];
}

export function emboldenOutline(outline: Outline, stroke: number): Outline {
  const source = outline.points;
  const contours = contoursOf(outline.verbs);
  const area = contours.reduce((total, contour) => total + signedArea(source, contour), 0);
  if (stroke === 0 || area === 0) return outline;
  const distance = (stroke / 2) * Math.sign(area);
  const points = source.slice();
  for (const contour of contours) {
    for (let index = contour.start; index < contour.end; index++) {
      const previous = neighbour(source, contour, index, -1);
      const next = neighbour(source, contour, index, 1);
      if (previous === undefined || next === undefined) continue;
      const [inX, inY] = direction(source, previous, index);
      const [outX, outY] = direction(source, index, next);
      const spread = Math.max(1 + inX * outX + inY * outY, 2 / MITER_LIMIT ** 2);
      const scale = distance / spread;
      points[index * COORDINATES] = (source[index * COORDINATES] ?? 0) + (inY + outY) * scale;
      points[index * COORDINATES + 1] =
        (source[index * COORDINATES + 1] ?? 0) - (inX + outX) * scale;
    }
  }
  return { verbs: outline.verbs, points };
}
