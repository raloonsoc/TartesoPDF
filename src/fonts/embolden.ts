import { type Outline, PathVerb } from './outline.ts';

const COORDINATES = 2;
const MITER_LIMIT = 2;
const MIN_SPREAD = 2 / MITER_LIMIT ** 2;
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

function neighbour(
  points: Float64Array,
  contour: Contour,
  index: number,
  step: 1 | -1,
): number | undefined {
  const x = points[index * COORDINATES] ?? 0;
  const y = points[index * COORDINATES + 1] ?? 0;
  let candidate = index;
  for (let remaining = contour.end - contour.start - 1; remaining > 0; remaining--) {
    candidate += step;
    if (candidate === contour.end) candidate = contour.start;
    else if (candidate < contour.start) candidate = contour.end - 1;
    const dx = (points[candidate * COORDINATES] ?? 0) - x;
    const dy = (points[candidate * COORDINATES + 1] ?? 0) - y;
    if (Math.abs(dx) > COINCIDENCE || Math.abs(dy) > COINCIDENCE) return candidate;
  }
  return undefined;
}

function shiftContour(
  source: Float64Array,
  target: Float64Array,
  contour: Contour,
  distance: number,
): void {
  for (let index = contour.start; index < contour.end; index++) {
    const previous = neighbour(source, contour, index, -1);
    const next = neighbour(source, contour, index, 1);
    if (previous === undefined || next === undefined) continue;
    const x = source[index * COORDINATES] ?? 0;
    const y = source[index * COORDINATES + 1] ?? 0;
    let inX = x - (source[previous * COORDINATES] ?? 0);
    let inY = y - (source[previous * COORDINATES + 1] ?? 0);
    let outX = (source[next * COORDINATES] ?? 0) - x;
    let outY = (source[next * COORDINATES + 1] ?? 0) - y;
    const inLength = Math.sqrt(inX * inX + inY * inY);
    const outLength = Math.sqrt(outX * outX + outY * outY);
    inX /= inLength;
    inY /= inLength;
    outX /= outLength;
    outY /= outLength;
    const scale = distance / Math.max(1 + inX * outX + inY * outY, MIN_SPREAD);
    target[index * COORDINATES] = x + (inY + outY) * scale;
    target[index * COORDINATES + 1] = y - (inX + outX) * scale;
  }
}

export function emboldenOutline(outline: Outline, stroke: number): Outline {
  const source = outline.points;
  const contours = contoursOf(outline.verbs);
  const area = contours.reduce((total, contour) => total + signedArea(source, contour), 0);
  if (stroke === 0 || area === 0) return outline;
  const distance = (stroke / 2) * Math.sign(area);
  const points = source.slice();
  for (const contour of contours) shiftContour(source, points, contour, distance);
  return { verbs: outline.verbs, points };
}
