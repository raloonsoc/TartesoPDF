import { dashSubpaths } from './dash.ts';
import { fillPath } from './fill.ts';
import { FLATTEN_TOLERANCE_PX, flattenPath } from './flatten.ts';
import { buildOutline, transformSubpaths } from './outline.ts';
import { type Matrix, type Path, transformPath } from './path.ts';
import { RasterError } from './raster-error.ts';
import { type Color, type Surface, validateColor } from './surface.ts';

export type StrokeStyle = {
  readonly width: number;
  readonly cap: 'butt' | 'round' | 'square';
  readonly join: 'miter' | 'round' | 'bevel';
  readonly miterLimit: number;
  readonly dash: {
    readonly lengths: readonly number[];
    readonly phase: number;
  };
};

const HAIRLINE_HALF_WIDTH = 0.5;

export function strokePath(
  surface: Surface,
  path: Path,
  style: StrokeStyle,
  matrix: Matrix,
  color: Color,
): void {
  validateColor(color);
  if (style.cap !== 'butt' && style.cap !== 'round' && style.cap !== 'square') {
    throw new RasterError(`Remate de trazo desconocido: ${String(style.cap)}`);
  }
  if (style.join !== 'miter' && style.join !== 'round' && style.join !== 'bevel') {
    throw new RasterError(`Unión de trazo desconocida: ${String(style.join)}`);
  }
  if (!Number.isFinite(style.width) || style.width < 0) return;

  const tolerance = FLATTEN_TOLERANCE_PX / matrixScale(matrix);
  const flattened = flattenPath(path, tolerance);
  const subpaths = dashSubpaths(flattened, style.dash.lengths, style.dash.phase);
  const hairline = style.width === 0;
  const source = hairline ? transformSubpaths(subpaths, matrix) : subpaths;
  const outline = buildOutline(source, hairline ? HAIRLINE_HALF_WIDTH : style.width / 2, style);
  if (outline.verbs.length === 0) return;

  const outlinePath: Path = {
    verbs: Uint8Array.from(outline.verbs),
    points: Float64Array.from(outline.points),
  };
  const devicePath = hairline ? outlinePath : transformPath(outlinePath, matrix);
  fillPath(surface, devicePath, 'nonzero', color);
}

function matrixScale(matrix: Matrix): number {
  const scale = Math.hypot(matrix.a, matrix.b, matrix.c, matrix.d);
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}
