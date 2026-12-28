import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import { type CoverageSink, fillSink, type WorkCharge } from './coverage.ts';
import { dashSubpaths } from './dash.ts';
import { fillPath } from './fill.ts';
import { fillPathWithSource, sourceSink } from './fill-source.ts';
import { fillInked } from './inked-fill.ts';
import type { PixelSource } from './paint-source.ts';
import { chargeFlattening, FLATTEN_TOLERANCE_PX, flattenPath, type Subpath } from './flatten.ts';
import { buildOutline, transformJoins, transformSubpaths } from './outline.ts';
import { type Matrix, type Path, transformPath } from './path.ts';
import { fillAccumulated, type OutlineSource } from './stroke-mask.ts';
import { RasterError } from './raster-error.ts';
import {
  circleSides,
  dashVerbs,
  dotVerbs,
  type Join,
  type Outline,
  type Turn,
  vertexVerbs,
} from './shape.ts';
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

const MAX_WHOLE_STROKE_POINTS = 1 << 21;
const OUTLINE_BATCH_VERBS = 1 << 18;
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
  const flattened = flattenPath(path, tolerance, chargeFlattening(charge));
  let coordinates = 0;
  for (const subpath of flattened) coordinates += subpath.points.length;
  const huge = coordinates > MAX_WHOLE_STROKE_POINTS * 2;
  const simplifyTolerance = SIMPLIFY_TOLERANCE_PX / safeScale;
  const { lengths, phase } = style.dash;
  const hairline = style.width === 0;
  const halfWidth = hairline ? HAIRLINE_HALF_WIDTH : style.width / 2;
  const radiusPx = hairline ? HAIRLINE_HALF_WIDTH : halfWidth * scale;
  const sides = circleSides(radiusPx);
  const dashStroke = {
    lengths,
    phase,
    cap: style.cap,
    width: style.width,
    scale: safeScale,
    dashVerbs: dashVerbs(style.cap, sides),
    dotVerbs: dotVerbs(style.cap, sides),
    vertexVerbs: (turn: Turn) => vertexVerbs(turn, style.join, sides),
  };
  const chargeVerbs = (verbs: number): void => charge?.(verbs * OUTLINE_VERB_WORK);

  const emitOutline = (
    emit: (devicePath: Path) => void,
    source: readonly Subpath[],
    joins: readonly Join[] = [],
  ): void => {
    const simplified = source.map((subpath) => simplifySubpath(subpath, simplifyTolerance));
    const dashed = lengths.length > 0;
    const flush = (outline: Outline): void => {
      if (outline.verbs.length === 0) return;
      if (!dashed) chargeVerbs(outline.verbs.length);
      const built: Path = {
        verbs: Uint8Array.from(outline.verbs),
        points: Float64Array.from(outline.points),
      };
      emit(hairline ? built : transformPath(built, matrix));
    };
    const rest = buildOutline(
      hairline ? transformSubpaths(simplified, matrix) : simplified,
      halfWidth,
      style,
      radiusPx,
      hairline ? transformJoins(joins, matrix) : joins,
      dashed ? chargeVerbs : undefined,
      huge ? { verbs: OUTLINE_BATCH_VERBS, flush } : undefined,
    );
    flush(rest);
  };

  const outlinePath = (
    source: readonly Subpath[],
    joins: readonly Join[] = [],
  ): Path | undefined => {
    let whole: Path | undefined;
    emitOutline(
      (devicePath) => {
        whole = devicePath;
      },
      source,
      joins,
    );
    return whole;
  };

  const coverageSink = (): CoverageSink =>
    paintSource === undefined
      ? fillSink(surface, color, clip, paint)
      : sourceSink(surface, paintSource, clip, paint, charge);

  const fill = (devicePath: Path): void => {
    if (paintSource !== undefined) {
      fillPathWithSource(surface, devicePath, 'nonzero', paintSource, clip, paint, charge);
      return;
    }
    fillPath(surface, devicePath, 'nonzero', color, clip, paint, charge);
  };

  const dashed = dashSubpaths(flattened, dashStroke, matrix, charge);
  if (huge) {
    const faded = dashed.kind === 'inked' && dashed.ink > 0;
    const solid: OutlineSource = (emit) =>
      dashed.kind === 'plain'
        ? emitOutline(emit, dashed.subpaths)
        : emitOutline(emit, dashed.visible, dashed.joins);
    fillAccumulated(
      surface,
      faded ? (emit) => emitOutline(emit, dashed.dense) : solid,
      faded ? solid : undefined,
      faded ? dashed.ink : 1,
      coverageSink(),
      clip,
      charge,
    );
    return;
  }
  if (dashed.kind === 'plain') {
    const devicePath = outlinePath(dashed.subpaths);
    if (devicePath !== undefined) fill(devicePath);
    return;
  }
  const full = outlinePath(dashed.visible, dashed.joins);
  const faded = dashed.ink > 0 ? outlinePath(dashed.dense) : undefined;
  if (faded === undefined) {
    if (full !== undefined) fill(full);
    return;
  }
  fillInked(surface, faded, full, dashed.ink, coverageSink(), clip, charge);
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
