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

const PIECES_PER_PIXEL = 2;
const MIN_PIECES = 2;
const MAX_PIECES = 16;
const SIDES = 4;

type Corner = { readonly x: number; readonly y: number };

export function hasCurves({ verbs }: Path): boolean {
  return verbs.includes(PathVerb.quadratic) || verbs.includes(PathVerb.cubic);
}

export function cutToBox(
  path: Path,
  toBox: Matrix,
  box: FormBBox,
  pixels: number,
): Path | undefined {
  const pieces = Math.min(MAX_PIECES, Math.max(MIN_PIECES, Math.ceil(pixels * PIECES_PER_PIXEL)));
  const contours = flatten(path, toBox, pieces);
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
  pieces: number,
): Corner[][] | undefined {
  const contours: Corner[][] = [];
  let contour: Corner[] = [];
  let next = 0;
  const take = (): Corner => {
    const x = points[next] ?? Number.NaN;
    const y = points[next + 1] ?? Number.NaN;
    next += 2;
    return { x: a * x + c * y + e, y: b * x + d * y + f };
  };
  for (const verb of verbs) {
    if (verb === PathVerb.close) continue;
    if (verb === PathVerb.move) {
      contour = [take()];
      contours.push(contour);
      continue;
    }
    const start = contour.at(-1);
    if (start === undefined) return undefined;
    if (verb === PathVerb.line) contour.push(take());
    else if (verb === PathVerb.quadratic) bend(contour, [start, take(), take()], pieces);
    else bend(contour, [start, take(), take(), take()], pieces);
  }
  const finite = contours.every((corners) =>
    corners.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)),
  );
  return finite ? contours : undefined;
}

function bend(contour: Corner[], controls: readonly Corner[], pieces: number): void {
  for (let piece = 1; piece <= pieces; piece++) {
    let points = controls;
    while (points.length > 1) {
      const from = points;
      points = from.slice(1).map((to, index) => between(from[index] ?? to, to, piece / pieces));
    }
    const [end] = points;
    if (end !== undefined) contour.push(end);
  }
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
