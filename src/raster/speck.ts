import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import type { Matrix, Path } from './path.ts';
import type { Color, Surface } from './surface.ts';
import { cover } from './tiny.ts';
import { measureSpeck, type SpeckArea } from './speck-area.ts';

const MAX_EXTENT_PX = 1;
const MAX_SPECK_VERBS = 4096;

const measures = new WeakMap<Path, SpeckArea | null>();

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
    measure = measureSpeck(path);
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
