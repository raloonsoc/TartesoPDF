import { normalizeVertices, type Subpath } from './flatten.ts';

const MAX_DASHES = 200_000;
const MAX_DASHES_PER_STROKE = 1 << 19;
const MINIMUM_PERIOD_PX = 0.25;

type PreparedPattern = {
  readonly pattern: number[];
  readonly total: number;
  readonly startIndex: number;
  readonly startRemaining: number;
  readonly onCount: number;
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

export function dashSubpaths(
  subpaths: readonly Subpath[],
  lengths: readonly number[],
  phase: number,
  scale: number,
  capReach: number,
): readonly Subpath[] {
  const prepared = preparePattern(lengths, phase, scale, capReach);
  if (prepared === undefined || exceedsStrokeDashes(subpaths, prepared)) return subpaths;
  const output: Subpath[] = [];
  for (const subpath of subpaths) {
    const result = dashOneSubpath(subpath, prepared);
    if (result === null) return subpaths;
    for (const item of result) output.push(item);
  }
  return output;
}

function exceedsStrokeDashes(subpaths: readonly Subpath[], prepared: PreparedPattern): boolean {
  let dashes = 0;
  for (const subpath of subpaths) {
    dashes += countDashes(polylineLength(subpath), prepared);
    if (dashes > MAX_DASHES_PER_STROKE) return true;
  }
  return false;
}

function countDashes(length: number, prepared: PreparedPattern): number {
  const { pattern, total, onCount, startIndex, startRemaining } = prepared;
  let dashes = Math.floor(length / total) * onCount;
  let left = length % total;
  let index = startIndex;
  let remaining = startRemaining;
  for (let step = 0; step <= pattern.length && left > 0; step++) {
    if (index % 2 === 0) dashes++;
    left -= remaining;
    index = (index + 1) % pattern.length;
    remaining = pattern[index] ?? 0;
  }
  return dashes;
}

function polylineLength({ points, closed }: Subpath): number {
  const count = closed ? points.length : points.length - 2;
  let length = 0;
  for (let index = 0; index < count; index += 2) {
    const next = (index + 2) % points.length;
    length += Math.hypot(
      (points[next] ?? 0) - (points[index] ?? 0),
      (points[next + 1] ?? 0) - (points[index + 1] ?? 0),
    );
  }
  return length;
}

function preparePattern(
  lengths: readonly number[],
  phase: number,
  scale: number,
  capReach: number,
): PreparedPattern | undefined {
  if (lengths.length === 0 || !Number.isFinite(phase)) return undefined;
  let originalTotal = 0;
  for (const length of lengths) {
    if (!Number.isFinite(length) || length < 0) return undefined;
    originalTotal += length;
  }
  if (!Number.isFinite(originalTotal) || !(originalTotal > 0)) return undefined;
  const enlargement = Math.max(1, MINIMUM_PERIOD_PX / (originalTotal * scale));
  if (!Number.isFinite(enlargement)) return undefined;
  if (enlargement > 1 && originalTotal <= capReach) return undefined;
  const enlarged = lengths.map((length) => length * enlargement);
  const pattern = lengths.length % 2 === 1 ? [...enlarged, ...enlarged] : enlarged;
  let total = 0;
  for (const length of pattern) total += length;
  if (!Number.isFinite(total) || !(total > 0)) return undefined;

  let offset = (phase * enlargement) % total;
  if (offset < 0) offset += total;
  let startIndex = 0;
  let startRemaining = pattern[0] ?? 0;
  while (offset > 0) {
    if (startRemaining > offset) {
      startRemaining -= offset;
      break;
    }
    offset -= startRemaining;
    startIndex = (startIndex + 1) % pattern.length;
    startRemaining = pattern[startIndex] ?? 0;
  }
  return {
    pattern,
    total,
    startIndex,
    startRemaining,
    onCount: pattern.length / 2,
  };
}

function dashOneSubpath(subpath: Subpath, prepared: PreparedPattern): Subpath[] | null {
  if (!subpath.hasSegment) return [];
  const vertices = normalizeVertices(subpath.points, subpath.smooth, subpath.closed);
  const vertexCount = vertices.x.length;
  if (vertexCount < 2) {
    return prepared.startIndex % 2 === 0 ? [subpath] : [];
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

  for (let segment = 0; segment < segmentCount; segment++) {
    const endVertex = closed ? (segment + 1) % vertexCount : segment + 1;
    const x0 = vertices.x[segment] ?? 0;
    const y0 = vertices.y[segment] ?? 0;
    const x1 = vertices.x[endVertex] ?? 0;
    const y1 = vertices.y[endVertex] ?? 0;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || !(length > 0)) return null;
    pathLength += length;
    if (!Number.isFinite(pathLength)) return null;
    segX0.push(x0);
    segY0.push(y0);
    segX1.push(x1);
    segY1.push(y1);
    segLength.push(length);
    segDirX.push(dx / length);
    segDirY.push(dy / length);
    segEndSmooth.push(vertices.smooth[endVertex] ?? 0);
  }

  if (!(countDashes(pathLength, prepared) <= MAX_DASHES)) return null;

  const pattern = prepared.pattern;
  let stateIndex = prepared.startIndex;
  let stateRemaining = prepared.startRemaining;
  const runs: Run[] = [];
  let runActive = false;
  let runPoints: number[] = [];
  let runSmooth: number[] = [];
  let runStartS = 0;
  let dashCount = 0;
  let baseS = 0;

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

    while (segmentLeft > 0) {
      if (stateRemaining === 0) {
        if (stateIndex % 2 === 0) {
          dashCount++;
          if (dashCount > MAX_DASHES) return null;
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
        if (dashCount > MAX_DASHES) return null;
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
            runs.push({
              points: runPoints,
              smooth: runSmooth,
              sStart: runStartS,
              sEnd: baseS + segmentPosition,
              zeroLengthDash: false,
              directionX: 0,
              directionY: 0,
            });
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
      runs.push({
        points: runPoints,
        smooth: runSmooth,
        sStart: runStartS,
        sEnd: baseS + segmentPosition,
        zeroLengthDash: false,
        directionX: 0,
        directionY: 0,
      });
      runActive = false;
      runPoints = [];
      runSmooth = [];
      const nextIndex = (stateIndex + 1) % pattern.length;
      stateIndex = nextIndex;
      stateRemaining = pattern[nextIndex] ?? 0;
    }
    baseS += length;
  }

  if (runActive) {
    runs.push({
      points: runPoints,
      smooth: runSmooth,
      sStart: runStartS,
      sEnd: baseS,
      zeroLengthDash: false,
      directionX: 0,
      directionY: 0,
    });
  }

  if (closed && runs.length > 0) {
    const first = runs[0];
    const last = runs[runs.length - 1];
    if (first !== undefined && last !== undefined) {
      if (
        runs.length === 1 &&
        first.sStart === 0 &&
        first.sEnd === pathLength &&
        !first.zeroLengthDash
      ) {
        return [toSubpath(first, true)];
      }
      if (
        runs.length > 1 &&
        first.sStart === 0 &&
        !first.zeroLengthDash &&
        last.sEnd === pathLength
      ) {
        const mergedPoints = [...last.points, ...first.points.slice(2)];
        const mergedSmooth = [...last.smooth, ...first.smooth.slice(1)];
        const merged: Run = {
          points: mergedPoints,
          smooth: mergedSmooth,
          sStart: last.sStart,
          sEnd: first.sEnd,
          zeroLengthDash: false,
          directionX: 0,
          directionY: 0,
        };
        const result: Subpath[] = [toSubpath(merged, false)];
        for (let index = 1; index < runs.length - 1; index++) {
          const run = runs[index];
          if (run !== undefined) result.push(toSubpath(run, false));
        }
        return result;
      }
    }
  }

  return runs.map((run) => toSubpath(run, false));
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
