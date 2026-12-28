import {
  countDashes,
  FULL_INK,
  type DashPattern,
  inkLevel,
  preparePattern,
  skipLength,
} from './dash-pattern.ts';
import { normalizeVertices, type Subpath } from './flatten.ts';
import type { Matrix } from './path.ts';
import type { StrokeStyle } from './stroke.ts';

const MAX_DASHES = 200_000;
const MAX_DASHES_PER_STROKE = 1 << 19;
const DENSE_PERIOD_PX = 0.125;

export type DashLayers = ReadonlyMap<number, readonly Subpath[]>;

export type DashStroke = {
  readonly lengths: readonly number[];
  readonly phase: number;
  readonly cap: StrokeStyle['cap'];
  readonly width: number;
};

type Dashing = {
  readonly pattern: DashPattern;
  readonly matrix: Matrix;
  readonly stroke: DashStroke;
};

type Run = {
  readonly points: number[];
  readonly smooth: number[];
  readonly sStart: number;
  readonly sEnd: number;
  readonly zeroLengthDash: boolean;
  readonly directionX: number;
  readonly directionY: number;
};

type DenseRun = {
  readonly level: number;
  readonly points: number[];
  readonly smooth: number[];
};

export function dashSubpaths(
  subpaths: readonly Subpath[],
  stroke: DashStroke,
  matrix: Matrix,
): DashLayers {
  const solid: DashLayers = new Map([[FULL_INK, subpaths]]);
  const pattern = preparePattern(stroke.lengths, stroke.phase);
  if (pattern === undefined) return solid;
  const dashing: Dashing = { pattern, matrix, stroke };
  if (exceedsStrokeDashes(subpaths, dashing)) return solid;
  const layers = new Map<number, Subpath[]>();
  for (const subpath of subpaths) {
    if (!dashOneSubpath(subpath, dashing, layers)) return solid;
  }
  return layers;
}

function addToLayer(layers: Map<number, Subpath[]>, level: number, subpath: Subpath): void {
  if (level === 0) return;
  const layer = layers.get(level);
  if (layer === undefined) layers.set(level, [subpath]);
  else layer.push(subpath);
}

function isDense(dx: number, dy: number, length: number, { pattern, matrix }: Dashing): boolean {
  const { a, b, c, d } = matrix;
  return (pattern.total * Math.hypot(a * dx + c * dy, b * dx + d * dy)) / length < DENSE_PERIOD_PX;
}

function segmentInk(dx: number, dy: number, length: number, dashing: Dashing): number {
  const { pattern, matrix, stroke } = dashing;
  const { a, b, c, d } = matrix;
  const hairlineWidth = length / Math.hypot(a * dx + c * dy, b * dx + d * dy);
  const width = stroke.width === 0 ? hairlineWidth : stroke.width;
  return inkLevel(pattern, stroke.cap, width);
}

function exceedsStrokeDashes(subpaths: readonly Subpath[], dashing: Dashing): boolean {
  let dashes = 0;
  for (const subpath of subpaths) {
    dashes += countDashes(visibleLength(subpath, dashing), dashing.pattern);
    if (dashes > MAX_DASHES_PER_STROKE) return true;
  }
  return false;
}

function visibleLength({ points, closed }: Subpath, dashing: Dashing): number {
  const count = closed ? points.length : points.length - 2;
  let visible = 0;
  for (let index = 0; index < count; index += 2) {
    const next = (index + 2) % points.length;
    const dx = (points[next] ?? 0) - (points[index] ?? 0);
    const dy = (points[next + 1] ?? 0) - (points[index + 1] ?? 0);
    const length = Math.hypot(dx, dy);
    if (length > 0 && !isDense(dx, dy, length, dashing)) visible += length;
  }
  return visible;
}

function dashOneSubpath(
  subpath: Subpath,
  dashing: Dashing,
  layers: Map<number, Subpath[]>,
): boolean {
  const prepared = dashing.pattern;
  if (!subpath.hasSegment) return true;
  const vertices = normalizeVertices(subpath.points, subpath.smooth, subpath.closed);
  const vertexCount = vertices.x.length;
  if (vertexCount < 2) {
    if (prepared.startIndex % 2 === 0) addToLayer(layers, FULL_INK, subpath);
    return true;
  }

  const closed = subpath.closed;
  const segmentCount = closed ? vertexCount : vertexCount - 1;
  const segX0: number[] = [];
  const segY0: number[] = [];
  const segX1: number[] = [];
  const segY1: number[] = [];
  const segLength: number[] = [];
  const segDirX: number[] = [];
  const segDirY: number[] = [];
  const segEndSmooth: number[] = [];
  let pathLength = 0;
  let visible = 0;
  const segInk: (number | undefined)[] = [];

  for (let segment = 0; segment < segmentCount; segment++) {
    const endVertex = closed ? (segment + 1) % vertexCount : segment + 1;
    const x0 = vertices.x[segment] ?? 0;
    const y0 = vertices.y[segment] ?? 0;
    const x1 = vertices.x[endVertex] ?? 0;
    const y1 = vertices.y[endVertex] ?? 0;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || !(length > 0)) return false;
    pathLength += length;
    if (!Number.isFinite(pathLength)) return false;
    const dense = isDense(dx, dy, length, dashing);
    segInk.push(dense ? segmentInk(dx, dy, length, dashing) : undefined);
    if (!dense) visible += length;
    segX0.push(x0);
    segY0.push(y0);
    segX1.push(x1);
    segY1.push(y1);
    segLength.push(length);
    segDirX.push(dx / length);
    segDirY.push(dy / length);
    segEndSmooth.push(vertices.smooth[endVertex] ?? 0);
  }

  if (!(countDashes(visible, prepared) <= MAX_DASHES)) return false;

  const wholeInk = segInk[0];
  if (wholeInk !== undefined && segInk.every((ink) => ink === wholeInk)) {
    addToLayer(layers, wholeInk, subpath);
    return true;
  }

  const pattern = prepared.lengths;
  let stateIndex = prepared.startIndex;
  let stateRemaining = prepared.startRemaining;
  const runs: Run[] = [];
  let runActive = false;
  let runPoints: number[] = [];
  let runSmooth: number[] = [];
  let runStartS = 0;
  let dashCount = 0;
  let baseS = 0;
  let denseRun: DenseRun | undefined;

  const endDenseRun = (): void => {
    if (denseRun === undefined) return;
    addToLayer(layers, denseRun.level, toOpenSubpath(denseRun.points, denseRun.smooth));
    denseRun = undefined;
  };

  for (let segment = 0; segment < segmentCount; segment++) {
    const x0 = segX0[segment] ?? 0;
    const y0 = segY0[segment] ?? 0;
    const x1 = segX1[segment] ?? 0;
    const y1 = segY1[segment] ?? 0;
    const length = segLength[segment] ?? 0;
    const dirX = segDirX[segment] ?? 1;
    const dirY = segDirY[segment] ?? 0;
    let segmentPosition = 0;
    let segmentLeft = length;

    const level = segInk[segment];
    if (level !== undefined) {
      if (runActive) {
        runs.push(toRun(runPoints, runSmooth, runStartS, baseS));
        runActive = false;
        runPoints = [];
        runSmooth = [];
      }
      if (denseRun?.level !== level) {
        endDenseRun();
        denseRun = { level, points: [x0, y0], smooth: [0] };
      }
      denseRun.points.push(x1, y1);
      denseRun.smooth.push(segEndSmooth[segment] ?? 0);
      const state = skipLength(prepared, stateIndex, stateRemaining, length);
      stateIndex = state.index;
      stateRemaining = state.remaining;
      baseS += length;
      continue;
    }
    endDenseRun();

    while (segmentLeft > 0) {
      if (stateRemaining === 0) {
        if (stateIndex % 2 === 0) {
          dashCount++;
          if (dashCount > MAX_DASHES) return false;
          const ratio = segmentPosition / length;
          runs.push({
            points: [x0 + (x1 - x0) * ratio, y0 + (y1 - y0) * ratio],
            smooth: [0],
            sStart: baseS + segmentPosition,
            sEnd: baseS + segmentPosition,
            zeroLengthDash: true,
            directionX: dirX,
            directionY: dirY,
          });
        }
        const nextIndex = (stateIndex + 1) % pattern.length;
        stateIndex = nextIndex;
        stateRemaining = pattern[nextIndex] ?? 0;
        continue;
      }

      const step = Math.min(stateRemaining, segmentLeft);
      const on = stateIndex % 2 === 0;
      const startRatio = segmentPosition / length;
      segmentPosition += step;
      segmentLeft -= step;
      stateRemaining -= step;

      if (!on) {
        if (stateRemaining === 0) {
          const nextIndex = (stateIndex + 1) % pattern.length;
          stateIndex = nextIndex;
          stateRemaining = pattern[nextIndex] ?? 0;
        }
        continue;
      }

      if (!runActive) {
        dashCount++;
        if (dashCount > MAX_DASHES) return false;
        runPoints = [x0 + (x1 - x0) * startRatio, y0 + (y1 - y0) * startRatio];
        runSmooth = [0];
        runStartS = baseS + segmentPosition - step;
        runActive = true;
      }

      if (segmentLeft === 0) {
        runPoints.push(x1, y1);
        runSmooth.push(segEndSmooth[segment] ?? 0);
        if (stateRemaining === 0) {
          const nextIndex = (stateIndex + 1) % pattern.length;
          stateIndex = nextIndex;
          stateRemaining = pattern[nextIndex] ?? 0;
          if (stateIndex % 2 === 1) {
            runs.push(toRun(runPoints, runSmooth, runStartS, baseS + segmentPosition));
            runActive = false;
            runPoints = [];
            runSmooth = [];
          }
        }
        continue;
      }

      const ratio = segmentPosition / length;
      runPoints.push(x0 + (x1 - x0) * ratio, y0 + (y1 - y0) * ratio);
      runSmooth.push(0);
      runs.push(toRun(runPoints, runSmooth, runStartS, baseS + segmentPosition));
      runActive = false;
      runPoints = [];
      runSmooth = [];
      const nextIndex = (stateIndex + 1) % pattern.length;
      stateIndex = nextIndex;
      stateRemaining = pattern[nextIndex] ?? 0;
    }
    baseS += length;
  }

  if (runActive) runs.push(toRun(runPoints, runSmooth, runStartS, baseS));
  endDenseRun();
  for (const item of closeRuns(runs, closed, pathLength)) addToLayer(layers, FULL_INK, item);
  return true;
}

function closeRuns(runs: readonly Run[], closed: boolean, pathLength: number): Subpath[] {
  const first = runs[0];
  const last = runs[runs.length - 1];
  if (!closed || first === undefined || last === undefined) return runs.map(openSubpath);
  if (first.sStart !== 0 || first.zeroLengthDash || last.sEnd !== pathLength) {
    return runs.map(openSubpath);
  }
  if (runs.length === 1) return [toSubpath(first, true)];
  const merged = toRun(
    [...last.points, ...first.points.slice(2)],
    [...last.smooth, ...first.smooth.slice(1)],
    last.sStart,
    first.sEnd,
  );
  return [merged, ...runs.slice(1, -1)].map(openSubpath);
}

function toRun(points: number[], smooth: number[], sStart: number, sEnd: number): Run {
  return { points, smooth, sStart, sEnd, zeroLengthDash: false, directionX: 0, directionY: 0 };
}

function openSubpath(run: Run): Subpath {
  return toSubpath(run, false);
}

function toOpenSubpath(points: number[], smooth: number[]): Subpath {
  return toSubpath(toRun(points, smooth, 0, 0), false);
}

function toSubpath(run: Run, closed: boolean): Subpath {
  if (run.zeroLengthDash) {
    return {
      points: run.points,
      smooth: new Uint8Array([0]),
      closed: false,
      hasSegment: true,
      zeroLengthDash: true,
      directionX: run.directionX,
      directionY: run.directionY,
    };
  }
  return {
    points: run.points,
    smooth: Uint8Array.from(run.smooth),
    closed,
    hasSegment: true,
    zeroLengthDash: false,
    directionX: 0,
    directionY: 0,
  };
}
