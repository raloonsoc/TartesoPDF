import {
  countDashes,
  type DashPattern,
  inkAfter,
  inkBefore,
  inkFraction,
  preparePattern,
  skipLength,
} from './dash-pattern.ts';
import { closeRuns, mergeDenseClosure, openSubpath, type Run, toRun } from './dash-runs.ts';
import { normalizeVertices, type Subpath } from './flatten.ts';
import type { Matrix } from './path.ts';
import type { Join, Turn } from './shape.ts';
import type { StrokeStyle } from './stroke.ts';

const MAX_DASHES = 1 << 20;
const MAX_DASHES_PER_STROKE = 1 << 20;
const MAX_DASH_VERBS = 1 << 23;
const DENSE_PERIOD_PX = 0.125;
const SOLID_INK = 1 - 0.5 / 255;

export type DashResult =
  | { readonly kind: 'plain'; readonly subpaths: readonly Subpath[] }
  | {
      readonly kind: 'inked';
      readonly ink: number;
      readonly visible: readonly Subpath[];
      readonly dense: readonly Subpath[];
      readonly joins: readonly Join[];
    };

export type DashStroke = {
  readonly lengths: readonly number[];
  readonly phase: number;
  readonly cap: StrokeStyle['cap'];
  readonly width: number;
  readonly scale: number;
  readonly dashVerbs: number;
  readonly dotVerbs: number;
  readonly vertexVerbs: (turn: Turn) => number;
};

type Dashing = {
  readonly pattern: DashPattern;
  readonly matrix: Matrix;
  readonly visible: Subpath[];
  readonly dense: Subpath[];
  readonly joins: Join[];
  readonly stroke: DashStroke;
  dashesLeft: number;
  verbsLeft: number;
};

export function dashSubpaths(
  subpaths: readonly Subpath[],
  stroke: DashStroke,
  matrix: Matrix,
  charge?: (units: number) => void,
): DashResult {
  const solid: DashResult = { kind: 'plain', subpaths };
  const pattern = preparePattern(stroke.lengths, stroke.phase);
  if (pattern === undefined) return solid;
  const dashing: Dashing = {
    pattern,
    matrix,
    stroke,
    visible: [],
    dense: [],
    joins: [],
    dashesLeft: MAX_DASHES_PER_STROKE,
    verbsLeft: MAX_DASH_VERBS,
  };
  let dashes = 0;
  for (const subpath of subpaths) {
    charge?.(pattern.lengths.length);
    dashes += countDashes(visibleLength(subpath, dashing), pattern);
    if (dashes > MAX_DASHES_PER_STROKE) return proportional(subpaths, dashing);
  }
  for (const subpath of subpaths) {
    const outcome = dashOneSubpath(subpath, dashing);
    if (outcome === 'invalid') return solid;
    if (outcome === 'exhausted') return proportional(subpaths, dashing);
  }
  const { visible, dense, joins } = dashing;
  if (dense.length === 0) return { kind: 'plain', subpaths: visible };
  const hairlineCaps = stroke.width === 0 && stroke.cap !== 'butt';
  const ink = hairlineCaps ? 1 : inkFraction(pattern, stroke.cap, stroke.width);
  if (ink >= SOLID_INK && joins.length === 0) {
    return { kind: 'plain', subpaths: [...visible, ...dense] };
  }
  return { kind: 'inked', ink, visible, dense, joins };
}

function proportional(subpaths: readonly Subpath[], { pattern, stroke }: Dashing): DashResult {
  const width = stroke.width === 0 ? 1 / stroke.scale : stroke.width;
  const ink = inkFraction(pattern, stroke.cap, width);
  if (ink >= SOLID_INK) return { kind: 'plain', subpaths };
  return { kind: 'inked', ink, visible: [], dense: subpaths, joins: [] };
}

function isDense(dx: number, dy: number, length: number, { pattern, matrix }: Dashing): boolean {
  const { a, b, c, d } = matrix;
  return (pattern.total * Math.hypot(a * dx + c * dy, b * dx + d * dy)) / length < DENSE_PERIOD_PX;
}

function spendDash(dashing: Dashing, verbs: number): boolean {
  dashing.dashesLeft--;
  dashing.verbsLeft -= verbs;
  return dashing.dashesLeft >= 0 && dashing.verbsLeft >= 0;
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

function dashOneSubpath(subpath: Subpath, dashing: Dashing): 'done' | 'invalid' | 'exhausted' {
  const prepared = dashing.pattern;
  if (!subpath.hasSegment) return 'done';
  const vertices = normalizeVertices(subpath.points, subpath.smooth, subpath.closed);
  const vertexCount = vertices.x.length;
  if (vertexCount < 2) {
    if (prepared.startIndex % 2 === 0) dashing.visible.push(subpath);
    return 'done';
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
  const segDense: boolean[] = [];
  let denseSegments = 0;

  for (let segment = 0; segment < segmentCount; segment++) {
    const endVertex = closed ? (segment + 1) % vertexCount : segment + 1;
    const x0 = vertices.x[segment] ?? 0;
    const y0 = vertices.y[segment] ?? 0;
    const x1 = vertices.x[endVertex] ?? 0;
    const y1 = vertices.y[endVertex] ?? 0;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || !(length > 0)) return 'invalid';
    pathLength += length;
    if (!Number.isFinite(pathLength)) return 'invalid';
    const dense = isDense(dx, dy, length, dashing);
    segDense.push(dense);
    if (dense) denseSegments++;
    else visible += length;
    segX0.push(x0);
    segY0.push(y0);
    segX1.push(x1);
    segY1.push(y1);
    segLength.push(length);
    segDirX.push(dx / length);
    segDirY.push(dy / length);
    segEndSmooth.push(vertices.smooth[endVertex] ?? 0);
  }

  if (!(countDashes(visible, prepared) <= MAX_DASHES)) return 'exhausted';

  if (denseSegments === segmentCount) {
    dashing.dense.push(subpath);
    return 'done';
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
  const denseRuns: Run[] = [];
  let denseRun: Run | undefined;

  const turnAt = (segment: number): Turn => {
    const previous = (segment + segmentCount - 1) % segmentCount;
    return {
      inX: segDirX[previous] ?? 1,
      inY: segDirY[previous] ?? 0,
      outX: segDirX[segment] ?? 1,
      outY: segDirY[segment] ?? 0,
      smooth: (segEndSmooth[previous] ?? 0) !== 0,
    };
  };

  const joinAt = (segment: number): void => {
    dashing.joins.push({ x: segX0[segment] ?? 0, y: segY0[segment] ?? 0, ...turnAt(segment) });
  };

  const crossesBoundary = (): boolean =>
    inkBefore(prepared, stateIndex, stateRemaining) &&
    inkAfter(prepared, stateIndex, stateRemaining);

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

    if (segDense[segment] === true) {
      if (segment > 0 && segDense[segment - 1] !== true && crossesBoundary()) joinAt(segment);
      if (runActive) {
        runs.push(toRun(runPoints, runSmooth, runStartS, baseS));
        runActive = false;
        runPoints = [];
        runSmooth = [];
      }
      if (denseRun === undefined) {
        denseRun = toRun([x0, y0], [0], baseS, baseS);
        denseRuns.push(denseRun);
      }
      denseRun.points.push(x1, y1);
      denseRun.smooth.push(segEndSmooth[segment] ?? 0);
      denseRun.sEnd = baseS + length;
      const state = skipLength(prepared, stateIndex, stateRemaining, length);
      stateIndex = state.index;
      stateRemaining = state.remaining;
      baseS += length;
      continue;
    }
    if (denseRun !== undefined) {
      if (crossesBoundary()) joinAt(segment);
      denseRun = undefined;
    }

    while (segmentLeft > 0) {
      if (stateRemaining === 0) {
        if (stateIndex % 2 === 0) {
          dashCount++;
          if (dashCount > MAX_DASHES || !spendDash(dashing, dashing.stroke.dotVerbs)) {
            return 'exhausted';
          }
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
        if (dashCount > MAX_DASHES || !spendDash(dashing, dashing.stroke.dashVerbs)) {
          return 'exhausted';
        }
        runPoints = [x0 + (x1 - x0) * startRatio, y0 + (y1 - y0) * startRatio];
        runSmooth = [0];
        runStartS = baseS + segmentPosition - step;
        runActive = true;
      }

      if (runPoints.length > 2) dashing.verbsLeft -= dashing.stroke.vertexVerbs(turnAt(segment));
      if (dashing.verbsLeft < 0) return 'exhausted';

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
  const endsDense = segDense[segmentCount - 1] === true;
  if (closed) {
    mergeDenseClosure(denseRuns, pathLength);
    const mixed = (segDense[0] === true) !== endsDense;
    const inkAtStart = inkAfter(prepared, prepared.startIndex, prepared.startRemaining);
    if (mixed && inkAtStart && inkBefore(prepared, stateIndex, stateRemaining)) joinAt(0);
  }
  for (const run of denseRuns) dashing.dense.push(openSubpath(run));
  for (const item of closeRuns(runs, closed, pathLength)) dashing.visible.push(item);
  return 'done';
}
