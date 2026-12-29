import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import type { Matrix, Path } from './path.ts';
import {
  blendsPlainly,
  MAX_COORDINATES,
  MAX_VERBS,
  type PixelMemory,
  pixelMemory,
  pixelOperations,
} from './pixel-module.ts';
import { packWord } from './pixel-words.ts';
import type { Color, Surface } from './surface.ts';

const UNSUITABLE = 0;
const MEASURED = 1;

type Speck = {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly area: number;
};

const measures = new WeakMap<Path, Speck | null>();

export function fillSpeck(
  surface: Surface,
  path: Path,
  matrix: Matrix,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
): boolean {
  if (!blendsPlainly(paint)) return false;
  const target = pixelMemory(surface);
  if (target === undefined) return false;
  const known = measures.get(path);
  const speck = known === undefined ? measureSpeck(target, path, matrix) : known;
  if (speck === undefined || speck === null) return false;
  if (speck.area === 0) return true;
  const { width, height, stripes } = surface;
  target.clip = clip;
  const painted = pixelOperations(target).paintSpeck(
    speck.minX,
    speck.minY,
    speck.maxX,
    speck.maxY,
    speck.area,
    matrix.a,
    matrix.b,
    matrix.c,
    matrix.d,
    matrix.e,
    matrix.f,
    packWord(color.red, color.green, color.blue, 0),
    paint?.opacity ?? 1,
    width,
    height,
    clip?.left ?? 0,
    clip?.top ?? 0,
    clip?.right ?? width,
    clip?.bottom ?? height,
    stripes?.index ?? 0,
    stripes?.count ?? 1,
    stripes?.offset ?? 0,
    clip?.mask === undefined ? 0 : 1,
  );
  target.clip = undefined;
  return painted === 1;
}

function measureSpeck(target: PixelMemory, path: Path, matrix: Matrix): Speck | undefined {
  const { verbs, points } = path;
  if (verbs.length > MAX_VERBS || points.length > MAX_COORDINATES) return undefined;
  target.verbs.set(verbs);
  target.points.set(points);
  const { a, b, c, d } = matrix;
  const outcome = pixelOperations(target).measureSpeck(verbs.length, points.length, a, b, c, d);
  if (outcome === UNSUITABLE) measures.set(path, null);
  if (outcome !== MEASURED) return undefined;
  const result = target.points;
  const speck = {
    minX: result[0] ?? 0,
    minY: result[1] ?? 0,
    maxX: result[2] ?? 0,
    maxY: result[3] ?? 0,
    area: result[4] ?? 0,
  };
  measures.set(path, speck);
  return speck;
}
