import { type Path, PathVerb } from './path.ts';

const MAX_SPECK_VERTICES = 64;
const COORDINATES: readonly number[] = [2, 2, 4, 6, 0];

export type SpeckArea = {
  readonly area: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
};

type Contour = {
  readonly xs: number[];
  readonly ys: number[];
  twice: number;
  curved: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export function measureSpeck(path: Path): SpeckArea | null {
  const contours = traceContours(path);
  if (contours === null) return null;
  const inked: Contour[] = [];
  for (const contour of contours) {
    if (isFlat(contour)) continue;
    if (!(contour.curved ? isConvex(contour) : isSimple(contour))) return null;
    inked.push(contour);
  }
  const area = coveredArea(inked);
  if (area === undefined) return null;
  return {
    area,
    minX: Math.min(...contours.map((contour) => contour.minX)),
    minY: Math.min(...contours.map((contour) => contour.minY)),
    maxX: Math.max(...contours.map((contour) => contour.maxX)),
    maxY: Math.max(...contours.map((contour) => contour.maxY)),
  };
}

function traceContours({ verbs, points }: Path): Contour[] | null {
  const contours: Contour[] = [];
  let contour: Contour | undefined;
  let vertices = 0;
  let index = 0;
  let startX = 0;
  let startY = 0;
  let x = 0;
  let y = 0;
  const vertex = (toX: number, toY: number): boolean => {
    if (contour === undefined) return false;
    const last = contour.xs.length - 1;
    if (contour.xs[last] === toX && contour.ys[last] === toY) return true;
    contour.xs.push(toX);
    contour.ys.push(toY);
    contour.minX = Math.min(contour.minX, toX);
    contour.minY = Math.min(contour.minY, toY);
    contour.maxX = Math.max(contour.maxX, toX);
    contour.maxY = Math.max(contour.maxY, toY);
    vertices += 1;
    return Number.isFinite(toX) && Number.isFinite(toY) && vertices <= MAX_SPECK_VERTICES;
  };
  const cross = (ax: number, ay: number, bx: number, by: number): number =>
    (ax - startX) * (by - startY) - (bx - startX) * (ay - startY);
  for (const verb of verbs) {
    if (verb === PathVerb.move) {
      startX = points[index] ?? Number.NaN;
      startY = points[index + 1] ?? Number.NaN;
      x = startX;
      y = startY;
      contour = undefined;
      index += 2;
      continue;
    }
    if (verb === PathVerb.close) {
      x = startX;
      y = startY;
      contour = undefined;
      continue;
    }
    if (contour === undefined) {
      contour = { xs: [x], ys: [y], twice: 0, curved: false, minX: x, minY: y, maxX: x, maxY: y };
      contours.push(contour);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    }
    const count = COORDINATES[verb] ?? 0;
    const at = (offset: number): number => points[index + offset] ?? Number.NaN;
    const endX = at(count - 2);
    const endY = at(count - 1);
    if (verb === PathVerb.line) {
      contour.twice += cross(x, y, endX, endY);
    } else if (verb === PathVerb.quadratic) {
      contour.curved = true;
      contour.twice +=
        (2 * cross(x, y, at(0), at(1)) +
          cross(x, y, endX, endY) +
          2 * cross(at(0), at(1), endX, endY)) /
        3;
    } else {
      contour.curved = true;
      contour.twice +=
        (6 * cross(x, y, at(0), at(1)) +
          3 * cross(x, y, at(2), at(3)) +
          cross(x, y, endX, endY) +
          3 * cross(at(0), at(1), at(2), at(3)) +
          3 * cross(at(0), at(1), endX, endY) +
          6 * cross(at(2), at(3), endX, endY)) /
        10;
    }
    for (let offset = 0; offset < count; offset += 2) {
      if (!vertex(at(offset), at(offset + 1))) return null;
    }
    x = endX;
    y = endY;
    index += count;
  }
  for (const each of contours) dropClosingVertex(each);
  return contours;
}

function dropClosingVertex({ xs, ys }: Contour): void {
  if (xs.length < 2 || xs[0] !== xs[xs.length - 1] || ys[0] !== ys[ys.length - 1]) return;
  xs.pop();
  ys.pop();
}

function turn({ xs, ys }: Contour, a: number, b: number, c: number): number {
  const ax = xs[a] ?? 0;
  const ay = ys[a] ?? 0;
  return ((xs[b] ?? 0) - ax) * ((ys[c] ?? 0) - ay) - ((ys[b] ?? 0) - ay) * ((xs[c] ?? 0) - ax);
}

function advance({ xs, ys }: Contour, a: number, b: number, c: number): number {
  const bx = xs[b] ?? 0;
  const by = ys[b] ?? 0;
  return (bx - (xs[a] ?? 0)) * ((xs[c] ?? 0) - bx) + (by - (ys[a] ?? 0)) * ((ys[c] ?? 0) - by);
}

function isFlat(contour: Contour): boolean {
  for (let index = 2; index < contour.xs.length; index++) {
    if (turn(contour, 0, 1, index) !== 0) return false;
  }
  return true;
}

function isConvex(contour: Contour): boolean {
  const { xs, ys } = contour;
  const count = xs.length;
  let orientation = 0;
  let turnsInX = 0;
  let turnsInY = 0;
  let headingX = 0;
  let headingY = 0;
  for (let step = 0; step < 2 * count; step++) {
    const from = step % count;
    const to = (from + 1) % count;
    const after = (from + 2) % count;
    const alongX = Math.sign((xs[to] ?? 0) - (xs[from] ?? 0));
    const alongY = Math.sign((ys[to] ?? 0) - (ys[from] ?? 0));
    const counted = step >= count ? 1 : 0;
    if (alongX !== 0) {
      if (alongX === -headingX) turnsInX += counted;
      headingX = alongX;
    }
    if (alongY !== 0) {
      if (alongY === -headingY) turnsInY += counted;
      headingY = alongY;
    }
    const side = Math.sign(turn(contour, from, to, after));
    if (side === 0) {
      if (advance(contour, from, to, after) < 0) return false;
      continue;
    }
    if (orientation === -side) return false;
    orientation = side;
  }
  return turnsInX <= 2 && turnsInY <= 2;
}

function isSimple(contour: Contour): boolean {
  const count = contour.xs.length;
  for (let first = 0; first < count; first++) {
    const firstEnd = (first + 1) % count;
    const after = (first + 2) % count;
    if (
      turn(contour, first, firstEnd, after) === 0 &&
      advance(contour, first, firstEnd, after) < 0
    ) {
      return false;
    }
    for (let second = first + 2; second < count; second++) {
      const secondEnd = (second + 1) % count;
      if (secondEnd !== first && touches(contour, first, firstEnd, second, secondEnd)) return false;
    }
  }
  return true;
}

function touches(contour: Contour, a: number, b: number, c: number, d: number): boolean {
  const first = Math.sign(turn(contour, a, b, c));
  const second = Math.sign(turn(contour, a, b, d));
  if (first * second > 0) return false;
  const third = Math.sign(turn(contour, c, d, a));
  const fourth = Math.sign(turn(contour, c, d, b));
  if (third * fourth > 0) return false;
  if (first !== 0 || second !== 0) return true;
  const { xs, ys } = contour;
  const apart = (values: number[]): boolean =>
    Math.max(values[a] ?? 0, values[b] ?? 0) < Math.min(values[c] ?? 0, values[d] ?? 0) ||
    Math.max(values[c] ?? 0, values[d] ?? 0) < Math.min(values[a] ?? 0, values[b] ?? 0);
  return !apart(xs) && !apart(ys);
}

function coveredArea(contours: readonly Contour[]): number | undefined {
  let area = 0;
  for (const contour of contours) {
    let around = 0;
    for (const other of contours) {
      if (other === contour || !overlaps(contour, other)) continue;
      if (!isRectangle(contour) || !isRectangle(other)) return undefined;
      const inside = contains(other, contour);
      if (inside === contains(contour, other)) return undefined;
      if (inside) around += Math.sign(other.twice);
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

function contains(outer: Contour, inner: Contour): boolean {
  return (
    outer.minX <= inner.minX &&
    outer.minY <= inner.minY &&
    outer.maxX >= inner.maxX &&
    outer.maxY >= inner.maxY
  );
}

function isRectangle({ xs, ys, curved }: Contour): boolean {
  if (curved || xs.length !== 4) return false;
  for (let index = 0; index < 4; index++) {
    const next = (index + 1) % 4;
    if (xs[index] !== xs[next] && ys[index] !== ys[next]) return false;
  }
  return true;
}
