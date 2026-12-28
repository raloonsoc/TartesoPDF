import type { PaintOptions } from './composite.ts';
import type { Clip } from './clip-region.ts';
import { fillEdges, type WorkCharge } from './coverage.ts';
import { buildPathEdges } from './edges.ts';
import { fillEdgesByRow } from './fill-source.ts';
import { chargeFlattening } from './flatten.ts';
import { type Matrix, type Path, transformPath } from './path.ts';
import { blendsPlainly, fillInModule } from './pixel-module.ts';
import { RasterError } from './raster-error.ts';
import { type Color, type Surface, validateColor } from './surface.ts';

export type FillRule = 'nonzero' | 'even-odd';

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export function fillPath(
  surface: Surface,
  path: Path,
  rule: FillRule,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
  charge?: WorkCharge,
): void {
  validateColor(color);
  if (rule !== 'nonzero' && rule !== 'even-odd') {
    throw new RasterError(`Regla de relleno desconocida: ${String(rule)}`);
  }
  if (fillInModule(surface, path, IDENTITY, color, clip, paint, charge)) return;
  fillPathExactly(surface, path, rule, color, clip, paint, charge);
}

export function fillPathExactly(
  surface: Surface,
  path: Path,
  rule: FillRule,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
  charge?: WorkCharge,
): void {
  const edges = buildPathEdges(path, surface.height, chargeFlattening(charge));
  if (edges.count === 0) return;
  const evenOdd = rule === 'even-odd';
  if (
    paint !== undefined &&
    !blendsPlainly(paint) &&
    fillEdgesByRow(surface, edges, evenOdd, color, clip, paint, charge)
  ) {
    return;
  }
  fillEdges(surface, edges, evenOdd, color, clip, paint, charge);
}

export function fillGlyph(
  surface: Surface,
  outline: Path,
  matrix: Matrix,
  color: Color,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
  charge: WorkCharge | undefined,
): void {
  validateColor(color);
  if (fillInModule(surface, outline, matrix, color, clip, paint, charge)) return;
  fillPathExactly(surface, transformPath(outline, matrix), 'nonzero', color, clip, paint, charge);
}
