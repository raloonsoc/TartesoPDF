import { type Path, PathVerb } from './path.ts';

const MAX_SPECK_PIECES = 256;
const COORDINATES: readonly number[] = [2, 2, 4, 6, 0];

export type SpeckArea = {
  readonly area: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
};

const NO_INK: SpeckArea = { area: 0, minX: 0, minY: 0, maxX: 0, maxY: 0 };

type Piece = readonly number[];

type Contour = {
  readonly pieces: Piece[];
  twice: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export function measureSpeck(path: Path): SpeckArea | null {
  const contours = traceContours(path);
  if (contours === null) return null;
  const inked = contours.filter((contour) => !isFlat(contour));
  if (inked.length === 0) return NO_INK;
  if (!inked.every(isSimple)) return null;
  const area = coveredArea(inked);
  if (area === undefined) return null;
  return {
    area,
    minX: Math.min(...inked.map((contour) => contour.minX)),
    minY: Math.min(...inked.map((contour) => contour.minY)),
    maxX: Math.max(...inked.map((contour) => contour.maxX)),
    maxY: Math.max(...inked.map((contour) => contour.maxY)),
  };
}

function traceContours({ verbs, points }: Path): Contour[] | null {
  const contours: Contour[] = [];
  let contour: Contour | undefined;
  let pieces = 0;
  let index = 0;
  let startX = 0;
  let startY = 0;
  let x = 0;
  let y = 0;
  const cross = (ax: number, ay: number, bx: number, by: number): number =>
    (ax - startX) * (by - startY) - (bx - startX) * (ay - startY);
  const add = (piece: Piece): void => {
    if (contour === undefined) return;
    for (let at = 0; at < piece.length; at += 2) {
      contour.minX = Math.min(contour.minX, piece[at] ?? 0);
      contour.minY = Math.min(contour.minY, piece[at + 1] ?? 0);
      contour.maxX = Math.max(contour.maxX, piece[at] ?? 0);
      contour.maxY = Math.max(contour.maxY, piece[at + 1] ?? 0);
    }
    if (piece.every((value, at) => value === piece[at % 2])) return;
    contour.pieces.push(piece);
    pieces += 1;
  };
  const finish = (): void => {
    if (contour !== undefined && (x !== startX || y !== startY)) add([x, y, startX, startY]);
    contour = undefined;
  };
  for (const verb of verbs) {
    if (verb === PathVerb.move) {
      finish();
      startX = points[index] ?? Number.NaN;
      startY = points[index + 1] ?? Number.NaN;
      x = startX;
      y = startY;
      index += 2;
      continue;
    }
    if (verb === PathVerb.close) {
      finish();
      x = startX;
      y = startY;
      continue;
    }
    if (contour === undefined) {
      contour = { pieces: [], twice: 0, minX: x, minY: y, maxX: x, maxY: y };
      contours.push(contour);
    }
    const count = COORDINATES[verb] ?? 0;
    const at = (offset: number): number => points[index + offset] ?? Number.NaN;
    const endX = at(count - 2);
    const endY = at(count - 1);
    if (verb === PathVerb.line) {
      contour.twice += cross(x, y, endX, endY);
      add([x, y, endX, endY]);
    } else if (verb === PathVerb.quadratic) {
      const cx = at(0);
      const cy = at(1);
      contour.twice +=
        (2 * cross(x, y, cx, cy) + cross(x, y, endX, endY) + 2 * cross(cx, cy, endX, endY)) / 3;
      const ax = (x + cx) / 2;
      const ay = (y + cy) / 2;
      const bx = (cx + endX) / 2;
      const by = (cy + endY) / 2;
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      add([x, y, ax, ay, mx, my]);
      add([mx, my, bx, by, endX, endY]);
    } else {
      const cx = at(0);
      const cy = at(1);
      const dx = at(2);
      const dy = at(3);
      contour.twice +=
        (6 * cross(x, y, cx, cy) +
          3 * cross(x, y, dx, dy) +
          cross(x, y, endX, endY) +
          3 * cross(cx, cy, dx, dy) +
          3 * cross(cx, cy, endX, endY) +
          6 * cross(dx, dy, endX, endY)) /
        10;
      const ax = (x + cx) / 2;
      const ay = (y + cy) / 2;
      const hx = (cx + dx) / 2;
      const hy = (cy + dy) / 2;
      const bx = (dx + endX) / 2;
      const by = (dy + endY) / 2;
      const ex = (ax + hx) / 2;
      const ey = (ay + hy) / 2;
      const fx = (hx + bx) / 2;
      const fy = (hy + by) / 2;
      const mx = (ex + fx) / 2;
      const my = (ey + fy) / 2;
      add([x, y, ax, ay, ex, ey, mx, my]);
      add([mx, my, fx, fy, bx, by, endX, endY]);
    }
    x = endX;
    y = endY;
    index += count;
    if (pieces > MAX_SPECK_PIECES) return null;
  }
  finish();
  for (const each of contours) {
    if (!Number.isFinite(each.twice + each.minX + each.minY + each.maxX + each.maxY)) return null;
  }
  return contours;
}

function isFlat({ pieces }: Contour): boolean {
  const ax = pieces[0]?.[0] ?? 0;
  const ay = pieces[0]?.[1] ?? 0;
  const { x: bx, y: by } = firstDirection(pieces, ax, ay);
  return pieces.every((piece) => {
    for (let at = 0; at < piece.length; at += 2) {
      if (bx * ((piece[at + 1] ?? 0) - ay) !== by * ((piece[at] ?? 0) - ax)) return false;
    }
    return true;
  });
}

function firstDirection(pieces: readonly Piece[], x: number, y: number): { x: number; y: number } {
  for (const piece of pieces) {
    for (let at = 0; at < piece.length; at += 2) {
      const alongX = (piece[at] ?? 0) - x;
      const alongY = (piece[at + 1] ?? 0) - y;
      if (alongX !== 0 || alongY !== 0) return { x: alongX, y: alongY };
    }
  }
  return { x: 0, y: 0 };
}

function isSimple({ pieces }: Contour): boolean {
  const count = pieces.length;
  if (count < 3 || !pieces.every(advances)) return false;
  for (let first = 0; first < count; first++) {
    const piece = pieces[first] ?? [];
    for (let second = first + 1; second < count; second++) {
      const other = pieces[second] ?? [];
      if (second === first + 1) {
        if (!meetOnlyAtJoint(piece, other)) return false;
      } else if (first === 0 && second === count - 1) {
        if (!meetOnlyAtJoint(other, piece)) return false;
      } else if (!apart(piece, other)) {
        return false;
      }
    }
  }
  return true;
}

function advances(piece: Piece): boolean {
  for (let leg = 2; leg < piece.length; leg += 2) {
    if (turnsLessThanHalf(piece, leg)) return true;
  }
  return false;
}

function turnsLessThanHalf(piece: Piece, leg: number): boolean {
  const alongX = (piece[leg] ?? 0) - (piece[leg - 2] ?? 0);
  const alongY = (piece[leg + 1] ?? 0) - (piece[leg - 1] ?? 0);
  if (alongX === 0 && alongY === 0) return false;
  for (let at = 2; at < piece.length; at += 2) {
    const nextX = (piece[at] ?? 0) - (piece[at - 2] ?? 0);
    const nextY = (piece[at + 1] ?? 0) - (piece[at - 1] ?? 0);
    const turn = alongX * nextY - alongY * nextX;
    if (turn < 0) return false;
    if (turn === 0 && alongX * nextX + alongY * nextY < 0) return false;
  }
  return true;
}

function meetOnlyAtJoint(before: Piece, after: Piece): boolean {
  const x = after[0] ?? 0;
  const y = after[1] ?? 0;
  for (const piece of [before, after]) {
    for (let at = 0; at < piece.length; at += 2) {
      const alongX = (piece[at] ?? 0) - x;
      const alongY = (piece[at + 1] ?? 0) - y;
      if (alongX === 0 && alongY === 0) continue;
      if (splits(before, after, x, y, -alongY, alongX)) return true;
      if (splits(before, after, x, y, alongY, -alongX)) return true;
    }
  }
  return false;
}

function splits(
  before: Piece,
  after: Piece,
  x: number,
  y: number,
  normalX: number,
  normalY: number,
): boolean {
  for (let at = 0; at < before.length; at += 2) {
    const firstX = (before[at] ?? 0) - x;
    const firstY = (before[at + 1] ?? 0) - y;
    const side = firstX * normalX + firstY * normalY;
    if (side < 0) return false;
    if (side !== 0) continue;
    for (let next = 0; next < after.length; next += 2) {
      const secondX = (after[next] ?? 0) - x;
      const secondY = (after[next + 1] ?? 0) - y;
      const sameLine = firstX * secondY === firstY * secondX;
      if (sameLine && firstX * secondX + firstY * secondY > 0) return false;
    }
  }
  for (let at = 0; at < after.length; at += 2) {
    const side = ((after[at] ?? 0) - x) * normalX + ((after[at + 1] ?? 0) - y) * normalY;
    if (side > 0) return false;
  }
  return true;
}

function apart(first: Piece, second: Piece): boolean {
  return (
    separatedAlong(first, second, 1, 0) ||
    separatedAlong(first, second, 0, 1) ||
    separatedByHull(first, first, second) ||
    separatedByHull(second, first, second)
  );
}

function separatedByHull(hull: Piece, first: Piece, second: Piece): boolean {
  for (let from = 0; from < hull.length; from += 2) {
    for (let to = from + 2; to < hull.length; to += 2) {
      const alongX = (hull[to] ?? 0) - (hull[from] ?? 0);
      const alongY = (hull[to + 1] ?? 0) - (hull[from + 1] ?? 0);
      if (separatedAlong(first, second, -alongY, alongX)) return true;
      if (separatedAlong(first, second, alongX, alongY)) return true;
    }
  }
  return false;
}

function separatedAlong(first: Piece, second: Piece, axisX: number, axisY: number): boolean {
  let firstMin = Number.POSITIVE_INFINITY;
  let firstMax = Number.NEGATIVE_INFINITY;
  for (let at = 0; at < first.length; at += 2) {
    const value = (first[at] ?? 0) * axisX + (first[at + 1] ?? 0) * axisY;
    firstMin = Math.min(firstMin, value);
    firstMax = Math.max(firstMax, value);
  }
  let below = true;
  let above = true;
  for (let at = 0; at < second.length; at += 2) {
    const value = (second[at] ?? 0) * axisX + (second[at + 1] ?? 0) * axisY;
    below &&= value < firstMin;
    above &&= value > firstMax;
  }
  return below || above;
}

function coveredArea(contours: readonly Contour[]): number | undefined {
  let area = 0;
  for (const contour of contours) {
    let around = 0;
    for (const other of contours) {
      if (other === contour || !overlaps(contour, other)) continue;
      if (!contour.pieces.every((piece) => other.pieces.every((next) => apart(piece, next)))) {
        return undefined;
      }
      around += windingAt(other, contour.pieces[0]?.[0] ?? 0, contour.pieces[0]?.[1] ?? 0);
    }
    const within = around + Math.sign(contour.twice);
    area += (Math.abs(contour.twice) / 2) * (Number(within !== 0) - Number(around !== 0));
  }
  return area;
}

function overlaps(first: Contour, second: Contour): boolean {
  return (
    first.minX < second.maxX &&
    second.minX < first.maxX &&
    first.minY < second.maxY &&
    second.minY < first.maxY
  );
}

function windingAt({ pieces }: Contour, x: number, y: number): number {
  let winding = 0;
  for (const piece of pieces) {
    const ax = piece[0] ?? 0;
    const ay = piece[1] ?? 0;
    const bx = piece[piece.length - 2] ?? 0;
    const by = piece[piece.length - 1] ?? 0;
    const turn = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (ay <= y && by > y && turn > 0) winding += 1;
    else if (ay > y && by <= y && turn < 0) winding -= 1;
  }
  return winding;
}
