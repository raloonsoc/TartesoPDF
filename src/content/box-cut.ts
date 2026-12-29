import type { FormBBox } from './form-geometry.ts';
import type { Matrix } from './matrix.ts';
import {
  appendClose,
  appendLine,
  appendMove,
  buildPath,
  createPathBuilder,
  type Path,
  PathVerb,
} from './path.ts';

const MIN_PIECES = 2;
const MAX_PIECES = 16;
const MAX_CURVE_ERROR_PX = 1 / 64;
const CUBIC_BEND_SHARE = 6 / 8;
const SIDES = 4;

type Corner = { readonly x: number; readonly y: number };
type Curve = readonly [Corner, Corner, Corner, Corner];

export function hasCurves({ verbs }: Path): boolean {
  return verbs.includes(PathVerb.quadratic) || verbs.includes(PathVerb.cubic);
}

export function cutToBox(
  path: Path,
  toBox: Matrix,
  box: FormBBox,
  pixel: Corner,
): Path | undefined {
  const contours = flatten(path, toBox, pixel);
  if (contours === undefined) return undefined;
  const builder = createPathBuilder();
  for (const contour of contours) {
    let corners: readonly Corner[] = contour;
    for (let side = 0; side < SIDES; side++) corners = cutAtSide(corners, side, box);
    corners.forEach(({ x, y }, index) => {
      if (index === 0) appendMove(builder, x, y);
      else appendLine(builder, x, y);
    });
    if (corners.length > 0) appendClose(builder);
  }
  return buildPath(builder);
}

function flatten(
  { verbs, points }: Path,
  { a, b, c, d, e, f }: Matrix,
  pixel: Corner,
): Corner[][] | undefined {
  const contours: Corner[][] = [];
  let contour: Corner[] = [];
  let closed = false;
  let next = 0;
  const take = (): Corner => {
    const x = points[next] ?? Number.NaN;
    const y = points[next + 1] ?? Number.NaN;
    next += 2;
    return { x: a * x + c * y + e, y: b * x + d * y + f };
  };
  for (const verb of verbs) {
    if (verb === PathVerb.close) {
      closed = true;
      continue;
    }
    if (verb === PathVerb.move) {
      closed = false;
      contour = [take()];
      contours.push(contour);
      continue;
    }
    const start = closed ? contour[0] : contour.at(-1);
    if (start === undefined) return undefined;
    if (closed) {
      contour = [start];
      contours.push(contour);
      closed = false;
    }
    if (verb === PathVerb.line) contour.push(take());
    else if (verb === PathVerb.quadratic) bend(contour, raised(start, take(), take()), pixel);
    else bend(contour, [start, take(), take(), take()], pixel);
  }
  const finite = contours.every((corners) =>
    corners.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)),
  );
  return finite ? contours : undefined;
}

function raised(start: Corner, control: Corner, end: Corner): Curve {
  return [start, between(start, control, 2 / 3), between(end, control, 2 / 3), end];
}

function bend(contour: Corner[], curve: Curve, pixel: Corner): void {
  const [start, first, second, end] = curve;
  const pieces = pieceCount(curve, pixel);
  for (let piece = 1; piece < pieces; piece++) {
    const share = piece / pieces;
    const rest = 1 - share;
    const atStart = rest * rest * rest;
    const atFirst = 3 * rest * rest * share;
    const atSecond = 3 * rest * share * share;
    const atEnd = share * share * share;
    contour.push({
      x: start.x * atStart + first.x * atFirst + second.x * atSecond + end.x * atEnd,
      y: start.y * atStart + first.y * atFirst + second.y * atSecond + end.y * atEnd,
    });
  }
  contour.push(end);
}

function pieceCount([start, first, second, end]: Curve, pixel: Corner): number {
  const bent = Math.max(bendPx(start, first, second, pixel), bendPx(first, second, end, pixel));
  const needed = Math.ceil(Math.sqrt((bent * CUBIC_BEND_SHARE) / MAX_CURVE_ERROR_PX));
  return Math.min(MAX_PIECES, Math.max(MIN_PIECES, needed));
}

function bendPx(from: Corner, middle: Corner, to: Corner, pixel: Corner): number {
  return Math.hypot(
    (from.x - 2 * middle.x + to.x) * pixel.x,
    (from.y - 2 * middle.y + to.y) * pixel.y,
  );
}

function between(from: Corner, to: Corner, share: number): Corner {
  return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
}

function cutAtSide(corners: readonly Corner[], side: number, box: FormBBox): Corner[] {
  const kept: Corner[] = [];
  let from = corners.at(-1);
  for (const to of corners) {
    if (from === undefined) return kept;
    const before = depthInside(from, side, box);
    const after = depthInside(to, side, box);
    if (before < 0 !== after < 0) kept.push(between(from, to, before / (before - after)));
    if (after >= 0) kept.push(to);
    from = to;
  }
  return kept;
}

function depthInside({ x, y }: Corner, side: number, box: FormBBox): number {
  if (side === 0) return x - box.left;
  if (side === 1) return box.right - x;
  if (side === 2) return y - box.bottom;
  return box.top - y;
}
