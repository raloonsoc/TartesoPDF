import type { PaintOptions } from './composite.ts';
import type { Clip } from './clip-region.ts';
import { fillEdges, type WorkCharge } from './coverage.ts';
import { buildPathEdges } from './edges.ts';
import { fillEdgesByRow } from './fill-source.ts';
import { chargeFlattening } from './flatten.ts';
import { settleOpaqueObject } from './opaque-object.ts';
import { type Matrix, type Path, transformPath } from './path.ts';
import { blendsPlainly, fillInModule, isSimpleOutline } from './pixel-module.ts';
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
  const settled = settleOpaqueObject(surface, path, IDENTITY, clip, paint);
  if (fillInModule(surface, path, IDENTITY, color, clip, settled, charge)) return;
  fillPathExactly(surface, path, rule, color, clip, settled, charge);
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
  const settled = settleOpaqueObject(surface, path, IDENTITY, clip, paint);
  if (
    settled !== undefined &&
    !blendsPlainly(settled) &&
    fillEdgesByRow(surface, edges, evenOdd, color, clip, settled, charge)
  ) {
    return;
  }
  fillEdges(surface, edges, evenOdd, color, clip, settled, charge);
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
  const settled = settleOpaqueObject(surface, outline, matrix, clip, paint);
  if (
    blendsPlainly(settled) &&
    isSimpleOutline(surface, outline, matrix) &&
    fillInModule(surface, outline, matrix, color, clip, settled, charge, true)
  ) {
    return;
  }
  fillPathExactly(surface, transformPath(outline, matrix), 'nonzero', color, clip, settled, charge);
}
