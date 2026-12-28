import type { Subpath } from './flatten.ts';

export type Run = {
  readonly points: number[];
  readonly smooth: number[];
  readonly sStart: number;
  sEnd: number;
  readonly zeroLengthDash: boolean;
  readonly directionX: number;
  readonly directionY: number;
};

export function joinClosure(
  runs: readonly Run[],
  denseRuns: Run[],
  pathLength: number,
  join: () => void,
): void {
  const firstDense = denseRuns[0];
  const lastDense = denseRuns[denseRuns.length - 1];
  const denseStart = firstDense?.sStart === 0;
  const denseEnd = lastDense?.sEnd === pathLength;
  if (denseStart && denseEnd && firstDense !== undefined && lastDense !== undefined) {
    denseRuns[denseRuns.length - 1] = toRun(
      [...lastDense.points, ...firstDense.points.slice(2)],
      [...lastDense.smooth, ...firstDense.smooth.slice(1)],
      lastDense.sStart,
      lastDense.sEnd,
    );
    denseRuns.shift();
    return;
  }
  const first = runs[0];
  const last = runs[runs.length - 1];
  if (denseStart && last?.sEnd === pathLength) join();
  if (denseEnd && first?.sStart === 0) join();
}

export function closeRuns(runs: readonly Run[], closed: boolean, pathLength: number): Subpath[] {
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

export function toRun(points: number[], smooth: number[], sStart: number, sEnd: number): Run {
  return { points, smooth, sStart, sEnd, zeroLengthDash: false, directionX: 0, directionY: 0 };
}

export function openSubpath(run: Run): Subpath {
  return toSubpath(run, false);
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
