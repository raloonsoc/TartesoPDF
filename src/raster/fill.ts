import type { PaintOptions } from './composite.ts';
import type { Clip } from './clip-region.ts';
import { fillEdges, type WorkCharge } from './coverage.ts';
import { buildPathEdges } from './edges.ts';
import { chargeFlattening } from './flatten.ts';
import type { Path } from './path.ts';
import { RasterError } from './raster-error.ts';
import { type Color, type Surface, validateColor } from './surface.ts';

export type FillRule = 'nonzero' | 'even-odd';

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
  const edges = buildPathEdges(path, surface.height, chargeFlattening(charge));
  if (edges.count === 0) return;
  fillEdges(surface, edges, rule === 'even-odd', color, clip, paint, charge);
}
