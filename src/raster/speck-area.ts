import { type Path, PathVerb } from './path.ts';

const MAX_SPECK_EDGES = 512;
const CURVE_SAMPLES = [0.25, 0.5, 0.75, 1];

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
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export function measureSpeck(path: Path): SpeckArea | null {
  const contours = traceContours(path);
  if (contours === null || contours.some(crossesItself)) return null;
  let area = 0;
  for (const contour of contours) {
    if (contour.twice === 0) continue;
    const around = windingAround(contour, contours);
    if (around === undefined) return null;
    const inside = around + Math.sign(contour.twice);
    area += (Math.abs(contour.twice) / 2) * (Number(inside !== 0) - Number(around !== 0));
  }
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
  let edges = 0;
  let index = 0;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  const at = (offset: number): number => points[index + offset] ?? Number.NaN;
  const begin = (): Contour => {
    const created = {
      xs: [x],
      ys: [y],
      twice: 0,
      minX: x,
      minY: y,
      maxX: x,
      maxY: y,
    };
    contours.push(created);
    return created;
  };
  const extend = (controlX: number, controlY: number): void => {
    if (contour === undefined) return;
    contour.minX = Math.min(contour.minX, controlX);
    contour.minY = Math.min(contour.minY, controlY);
    contour.maxX = Math.max(contour.maxX, controlX);
    contour.maxY = Math.max(contour.maxY, controlY);
  };
  const vertex = (toX: number, toY: number): void => {
    contour?.xs.push(toX);
    contour?.ys.push(toY);
    extend(toX, toY);
    edges += 1;
  };
  const add = (twice: number): void => {
    if (contour !== undefined) contour.twice += twice;
  };
  const cross = (ax: number, ay: number, bx: number, by: number): number =>
    (ax - startX) * (by - startY) - (bx - startX) * (ay - startY);
  for (const verb of verbs) {
    if (verb === PathVerb.move) {
      x = at(0);
      y = at(1);
      startX = x;
      startY = y;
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
    contour ??= begin();
    const fromX = x;
    const fromY = y;
    if (verb === PathVerb.line) {
      x = at(0);
      y = at(1);
      add(cross(fromX, fromY, x, y));
      vertex(x, y);
      index += 2;
    } else if (verb === PathVerb.quadratic) {
      const controlX = at(0);
      const controlY = at(1);
      x = at(2);
      y = at(3);
      add(
        (2 * cross(fromX, fromY, controlX, controlY) +
          cross(fromX, fromY, x, y) +
          2 * cross(controlX, controlY, x, y)) /
          3,
      );
      for (const t of CURVE_SAMPLES) {
        const s = 1 - t;
        vertex(
          s * s * fromX + 2 * s * t * controlX + t * t * x,
          s * s * fromY + 2 * s * t * controlY + t * t * y,
        );
      }
      extend(controlX, controlY);
      index += 4;
    } else {
      const firstX = at(0);
      const firstY = at(1);
      const secondX = at(2);
      const secondY = at(3);
      x = at(4);
      y = at(5);
      add(
        (6 * cross(fromX, fromY, firstX, firstY) +
          3 * cross(fromX, fromY, secondX, secondY) +
          cross(fromX, fromY, x, y) +
          3 * cross(firstX, firstY, secondX, secondY) +
          3 * cross(firstX, firstY, x, y) +
          6 * cross(secondX, secondY, x, y)) /
          10,
      );
      for (const t of CURVE_SAMPLES) {
        const s = 1 - t;
        vertex(
          s * s * s * fromX + 3 * s * s * t * firstX + 3 * s * t * t * secondX + t * t * t * x,
          s * s * s * fromY + 3 * s * s * t * firstY + 3 * s * t * t * secondY + t * t * t * y,
        );
      }
      extend(firstX, firstY);
      extend(secondX, secondY);
      index += 6;
    }
    if (edges > MAX_SPECK_EDGES) return null;
  }
  for (const each of contours) {
    if (!Number.isFinite(each.twice + each.minX + each.minY + each.maxX + each.maxY)) return null;
  }
  return contours;
}

function side({ xs, ys }: Contour, from: number, to: number, x: number, y: number): number {
  const ax = xs[from] ?? 0;
  const ay = ys[from] ?? 0;
  return ((xs[to] ?? 0) - ax) * (y - ay) - ((ys[to] ?? 0) - ay) * (x - ax);
}

function crossesItself(contour: Contour): boolean {
  const { xs, ys } = contour;
  const count = xs.length;
  for (let first = 0; first < count; first++) {
    const firstEnd = (first + 1) % count;
    for (let second = first + 2; second < count; second++) {
      const secondEnd = (second + 1) % count;
      const before = side(contour, first, firstEnd, xs[second] ?? 0, ys[second] ?? 0);
      const after = side(contour, first, firstEnd, xs[secondEnd] ?? 0, ys[secondEnd] ?? 0);
      if (before * after >= 0) continue;
      const near = side(contour, second, secondEnd, xs[first] ?? 0, ys[first] ?? 0);
      const far = side(contour, second, secondEnd, xs[firstEnd] ?? 0, ys[firstEnd] ?? 0);
      if (near * far < 0) return true;
    }
  }
  return false;
}

function windingAround(contour: Contour, contours: readonly Contour[]): number | undefined {
  let total = 0;
  for (const other of contours) {
    if (other === contour || other.twice === 0 || !overlaps(contour, other)) continue;
    const winding = windingOf(contour, other);
    if (winding === undefined) return undefined;
    total += winding;
  }
  return total;
}

function overlaps(first: Contour, second: Contour): boolean {
  return (
    first.minX < second.maxX &&
    second.minX < first.maxX &&
    first.minY < second.maxY &&
    second.minY < first.maxY
  );
}

function windingOf(contour: Contour, other: Contour): number | undefined {
  const { xs, ys } = contour;
  let winding: number | undefined;
  for (let index = 0; index < xs.length; index++) {
    const next = (index + 1) % xs.length;
    const x = xs[index] ?? 0;
    const y = ys[index] ?? 0;
    for (const t of [0, 0.5]) {
      const sample = windingAt(other, x + t * ((xs[next] ?? 0) - x), y + t * ((ys[next] ?? 0) - y));
      if (sample === undefined) continue;
      if (winding !== undefined && winding !== sample) return undefined;
      winding = sample;
    }
  }
  return winding;
}

function windingAt(contour: Contour, x: number, y: number): number | undefined {
  const { xs, ys } = contour;
  let winding = 0;
  for (let index = 0; index < xs.length; index++) {
    const next = (index + 1) % xs.length;
    const ax = xs[index] ?? 0;
    const ay = ys[index] ?? 0;
    const bx = xs[next] ?? 0;
    const by = ys[next] ?? 0;
    const turn = side(contour, index, next, x, y);
    const between =
      x >= Math.min(ax, bx) &&
      x <= Math.max(ax, bx) &&
      y >= Math.min(ay, by) &&
      y <= Math.max(ay, by);
    if (turn === 0 && between) return undefined;
    if (ay <= y && by > y && turn > 0) winding += 1;
    else if (ay > y && by <= y && turn < 0) winding -= 1;
  }
  return winding;
}
