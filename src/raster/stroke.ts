import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import type { WorkCharge } from './coverage.ts';
import { dashSubpaths } from './dash.ts';
import { FULL_INK } from './dash-pattern.ts';
import { fillPath } from './fill.ts';
import { fillPathWithSource } from './fill-source.ts';
import type { PixelSource } from './paint-source.ts';
import { FLATTEN_TOLERANCE_PX, flattenPath, type Subpath } from './flatten.ts';
import { buildOutline, transformSubpaths } from './outline.ts';
import { type Matrix, type Path, transformPath } from './path.ts';
import { RasterError } from './raster-error.ts';
import { simplifySubpath } from './simplify.ts';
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
const SIMPLIFY_TOLERANCE_PX = 0.025;
const OUTLINE_VERB_WORK = 16;

export function strokePath(
  surface: Surface,
  path: Path,
  style: StrokeStyle,
  matrix: Matrix,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
  paintSource?: PixelSource,
  charge?: WorkCharge,
): void {
  if (paintSource === undefined) validateColor(color);
  if (style.cap !== 'butt' && style.cap !== 'round' && style.cap !== 'square') {
    throw new RasterError(`Remate de trazo desconocido: ${String(style.cap)}`);
  }
  if (style.join !== 'miter' && style.join !== 'round' && style.join !== 'bevel') {
    throw new RasterError(`Unión de trazo desconocida: ${String(style.join)}`);
  }
  if (!Number.isFinite(style.width) || style.width < 0) return;

  const scale = matrixMaxScale(matrix);
  const safeScale = scale > 0 ? scale : 1;
  const tolerance = FLATTEN_TOLERANCE_PX / safeScale;
  const flattened = flattenPath(path, tolerance);
  const simplifyTolerance = SIMPLIFY_TOLERANCE_PX / safeScale;
  const { lengths, phase } = style.dash;
  const dashStroke = { lengths, phase, cap: style.cap, width: style.width };
  const hairline = style.width === 0;
  const halfWidth = hairline ? HAIRLINE_HALF_WIDTH : style.width / 2;
  const radiusPx = hairline ? HAIRLINE_HALF_WIDTH : halfWidth * scale;

  const paintLayer = (layer: readonly Subpath[], layerPaint: PaintOptions | undefined): void => {
    const subpaths = layer.map((subpath) => simplifySubpath(subpath, simplifyTolerance));
    const source = hairline ? transformSubpaths(subpaths, matrix) : subpaths;
    const outline = buildOutline(source, halfWidth, style, radiusPx);
    if (outline.verbs.length === 0) return;
    charge?.(outline.verbs.length * OUTLINE_VERB_WORK);

    const outlinePath: Path = {
      verbs: Uint8Array.from(outline.verbs),
      points: Float64Array.from(outline.points),
    };
    const devicePath = hairline ? outlinePath : transformPath(outlinePath, matrix);
    if (paintSource !== undefined) {
      fillPathWithSource(surface, devicePath, 'nonzero', paintSource, clip, layerPaint, charge);
      return;
    }
    fillPath(surface, devicePath, 'nonzero', color, clip, layerPaint, charge);
  };

  for (const [level, layer] of dashSubpaths(flattened, dashStroke, matrix)) {
    paintLayer(layer, level === FULL_INK ? paint : fadedPaint(paint, level / FULL_INK));
  }
}

function fadedPaint(paint: PaintOptions | undefined, ink: number): PaintOptions {
  const base = paint ?? {
    opacity: 1,
    blendMode: 'normal',
    softMask: undefined,
    knockout: undefined,
  };
  return { ...base, opacity: base.opacity * ink };
}

function matrixMaxScale(matrix: Matrix): number {
  const first = matrix.a * matrix.a + matrix.b * matrix.b;
  const second = matrix.c * matrix.c + matrix.d * matrix.d;
  const cross = matrix.a * matrix.c + matrix.b * matrix.d;
  const trace = first + second;
  const difference = first - second;
  const discriminant = Math.sqrt(Math.max(0, difference * difference + 4 * cross * cross));
  const squared = (trace + discriminant) / 2;
  if (!Number.isFinite(squared) || !(squared > 0)) return 0;
  return Math.sqrt(squared);
}
