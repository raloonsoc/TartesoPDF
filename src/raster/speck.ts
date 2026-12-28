import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import { type Matrix, type Path, PathVerb } from './path.ts';
import type { Color, Surface } from './surface.ts';
import { cover } from './tiny.ts';

const MAX_EXTENT_PX = 1;
const MAX_SPECK_VERBS = 4096;

type Measure = {
  readonly area: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
};

const measures = new WeakMap<Path, Measure | null>();

export function fillSpeck(
  surface: Surface,
  path: Path,
  matrix: Matrix,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
): boolean {
  if (path.verbs.length > MAX_SPECK_VERBS) return false;
  let measure = measures.get(path);
  if (measure === undefined) {
    measure = measurePath(path);
    measures.set(path, measure);
  }
  if (measure === null) return false;
  const { a, b, c, d, e, f } = matrix;
  const { minX, minY, maxX, maxY } = measure;
  const left = e + Math.min(a * minX, a * maxX) + Math.min(c * minY, c * maxY);
  const right = e + Math.max(a * minX, a * maxX) + Math.max(c * minY, c * maxY);
  const top = f + Math.min(b * minX, b * maxX) + Math.min(d * minY, d * maxY);
  const bottom = f + Math.max(b * minX, b * maxX) + Math.max(d * minY, d * maxY);
  const width = right - left;
  const height = bottom - top;
  if (!(width <= MAX_EXTENT_PX && height <= MAX_EXTENT_PX)) return false;
  const ink = measure.area * Math.abs(a * d - b * c);
  if (!(ink > 0)) return true;
  const column = Math.floor(left);
  const row = Math.floor(top);
  const nearX = width > 0 ? Math.min(1, (column + 1 - left) / width) : 1;
  const nearY = height > 0 ? Math.min(1, (row + 1 - top) / height) : 1;
  cover(surface, column, row, ink * nearX * nearY, color, clip, paint);
  cover(surface, column + 1, row, ink * (1 - nearX) * nearY, color, clip, paint);
  cover(surface, column, row + 1, ink * nearX * (1 - nearY), color, clip, paint);
  cover(surface, column + 1, row + 1, ink * (1 - nearX) * (1 - nearY), color, clip, paint);
  return true;
}

function measurePath({ verbs, points }: Path): Measure | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < points.length; index += 2) {
    const x = points[index] ?? 0;
    const y = points[index + 1] ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  let twice = 0;
  let index = 0;
  let startX = 0;
  let startY = 0;
  let x = 0;
  let y = 0;
  const at = (offset: number): number => (points[index + offset] ?? 0) - minX;
  const up = (offset: number): number => (points[index + offset] ?? 0) - minY;
  const line = (toX: number, toY: number): void => {
    twice += x * toY - toX * y;
    x = toX;
    y = toY;
  };
  for (const verb of verbs) {
    if (verb === PathVerb.move) {
      line(startX, startY);
      startX = at(0);
      startY = up(1);
      x = startX;
      y = startY;
      index += 2;
    } else if (verb === PathVerb.line) {
      line(at(0), up(1));
      index += 2;
    } else if (verb === PathVerb.quadratic) {
      const controlX = at(0);
      const controlY = up(1);
      const toX = at(2);
      const toY = up(3);
      twice +=
        (2 * (x * controlY - controlX * y) +
          (x * toY - toX * y) +
          2 * (controlX * toY - toX * controlY)) /
        3;
      x = toX;
      y = toY;
      index += 4;
    } else if (verb === PathVerb.cubic) {
      const firstX = at(0);
      const firstY = up(1);
      const secondX = at(2);
      const secondY = up(3);
      const toX = at(4);
      const toY = up(5);
      twice +=
        (6 * (x * firstY - firstX * y) +
          3 * (x * secondY - secondX * y) +
          (x * toY - toX * y) +
          3 * (firstX * secondY - secondX * firstY) +
          3 * (firstX * toY - toX * firstY) +
          6 * (secondX * toY - toX * secondY)) /
        10;
      x = toX;
      y = toY;
      index += 6;
    }
  }
  line(startX, startY);
  return { area: Math.abs(twice) / 2, minX, minY, maxX, maxY };
}
