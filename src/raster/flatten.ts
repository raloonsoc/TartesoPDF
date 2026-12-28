import { PathVerb, type Path, validatePath } from './path.ts';

export const FLATTEN_TOLERANCE_PX = 0.1;
const MAX_CURVE_SEGMENTS = 512;
const MAX_EXPANDED_SEGMENTS = 1 << 23;
const EXPANDED_SEGMENT_WORK = 16;

const QUADRATIC_CHORD_DIVISOR = 4;
const CUBIC_CHORD_ERROR_FACTOR = 6 / 8;

export type Subpath = {
  readonly points: number[];
  readonly smooth: Uint8Array;
  readonly closed: boolean;
  readonly hasSegment: boolean;
  readonly zeroLengthDash: boolean;
  readonly directionX: number;
  readonly directionY: number;
};

type MutableSubpath = {
  readonly points: number[];
  readonly smooth: number[];
  closed: boolean;
  hasSegment: boolean;
};

export function chargeFlattening(
  charge: ((units: number) => void) | undefined,
): ((extra: number) => void) | undefined {
  return charge && ((extra) => charge(extra * EXPANDED_SEGMENT_WORK));
}

export function flattenPath(
  path: Path,
  tolerance: number,
  chargeExpansion?: (extra: number) => void,
): Subpath[] {
  validatePath(path);
  const safeTolerance =
    Number.isFinite(tolerance) && tolerance > 0 ? tolerance : FLATTEN_TOLERANCE_PX;
  const subpaths: Subpath[] = [];
  let current: MutableSubpath | undefined;
  let hasCurrent = false;
  let currentX = 0;
  let currentY = 0;
  let startX = 0;
  let startY = 0;
  let pointIndex = 0;
  const expansion: Expansion = { left: MAX_EXPANDED_SEGMENTS, charge: chargeExpansion };

  const finish = (subpath: MutableSubpath): void => {
    subpaths.push({
      points: subpath.points,
      smooth: Uint8Array.from(subpath.smooth),
      closed: subpath.closed,
      hasSegment: subpath.hasSegment,
      zeroLengthDash: false,
      directionX: 0,
      directionY: 0,
    });
  };

  const ensureSubpath = (): MutableSubpath => {
    if (current === undefined) {
      startX = currentX;
      startY = currentY;
      current = { points: [currentX, currentY], smooth: [0], closed: false, hasSegment: false };
    }
    return current;
  };

  for (let verbIndex = 0; verbIndex < path.verbs.length; verbIndex++) {
    const verb = path.verbs[verbIndex] ?? PathVerb.close;
    if (verb === PathVerb.move) {
      const x = path.points[pointIndex] ?? 0;
      const y = path.points[pointIndex + 1] ?? 0;
      pointIndex += 2;
      if (current !== undefined) {
        finish(current);
        current = undefined;
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        hasCurrent = false;
        continue;
      }
      hasCurrent = true;
      currentX = x;
      currentY = y;
      startX = x;
      startY = y;
      current = { points: [x, y], smooth: [0], closed: false, hasSegment: false };
      continue;
    }

    if (verb === PathVerb.close) {
      if (current !== undefined) {
        current.closed = true;
        current.hasSegment = true;
        finish(current);
        current = undefined;
        currentX = startX;
        currentY = startY;
      }
      continue;
    }

    if (verb === PathVerb.line) {
      const x = path.points[pointIndex] ?? 0;
      const y = path.points[pointIndex + 1] ?? 0;
      pointIndex += 2;
      if (!hasCurrent || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      const subpath = ensureSubpath();
      subpath.points.push(x, y);
      subpath.smooth.push(0);
      subpath.hasSegment = true;
      currentX = x;
      currentY = y;
      continue;
    }

    if (verb === PathVerb.quadratic) {
      const controlX = path.points[pointIndex] ?? 0;
      const controlY = path.points[pointIndex + 1] ?? 0;
      const endX = path.points[pointIndex + 2] ?? 0;
      const endY = path.points[pointIndex + 3] ?? 0;
      pointIndex += 4;
      if (
        !hasCurrent ||
        !Number.isFinite(controlX) ||
        !Number.isFinite(controlY) ||
        !Number.isFinite(endX) ||
        !Number.isFinite(endY)
      ) {
        continue;
      }
      const subpath = ensureSubpath();
      flattenQuadratic(
        subpath,
        currentX,
        currentY,
        controlX,
        controlY,
        endX,
        endY,
        safeTolerance,
        expansion,
      );
      subpath.hasSegment = true;
      currentX = endX;
      currentY = endY;
      continue;
    }

    const control1X = path.points[pointIndex] ?? 0;
    const control1Y = path.points[pointIndex + 1] ?? 0;
    const control2X = path.points[pointIndex + 2] ?? 0;
    const control2Y = path.points[pointIndex + 3] ?? 0;
    const endX = path.points[pointIndex + 4] ?? 0;
    const endY = path.points[pointIndex + 5] ?? 0;
    pointIndex += 6;
    if (
      !hasCurrent ||
      !Number.isFinite(control1X) ||
      !Number.isFinite(control1Y) ||
      !Number.isFinite(control2X) ||
      !Number.isFinite(control2Y) ||
      !Number.isFinite(endX) ||
      !Number.isFinite(endY)
    ) {
      continue;
    }
    const subpath = ensureSubpath();
    flattenCubic(
      subpath,
      currentX,
      currentY,
      control1X,
      control1Y,
      control2X,
      control2Y,
      endX,
      endY,
      safeTolerance,
      expansion,
    );
    subpath.hasSegment = true;
    currentX = endX;
    currentY = endY;
  }

  if (current !== undefined) finish(current);
  return subpaths;
}

let chordedCurves = false;

export function takeCurveDegradation(): boolean {
  const degraded = chordedCurves;
  chordedCurves = false;
  return degraded;
}

type Expansion = {
  left: number;
  readonly charge: ((extra: number) => void) | undefined;
};

function expand(expansion: Expansion, wanted: number): number {
  const count = Math.max(1, Math.min(wanted, expansion.left));
  if (count < wanted) chordedCurves = true;
  expansion.left -= count;
  expansion.charge?.(count - 1);
  return count;
}

function curveSegmentCount(deviation: number, tolerance: number): number {
  if (!(deviation > tolerance)) return 1;
  const estimate = Math.sqrt(deviation / tolerance);
  if (!Number.isFinite(estimate)) return MAX_CURVE_SEGMENTS;
  const count = Math.ceil(estimate);
  return Math.min(count, MAX_CURVE_SEGMENTS);
}

function flattenQuadratic(
  subpath: MutableSubpath,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  tolerance: number,
  expansion: Expansion,
): void {
  const deviation = Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2) / QUADRATIC_CHORD_DIVISOR;
  const count = expand(expansion, curveSegmentCount(deviation, tolerance));
  for (let step = 1; step <= count; step++) {
    const t = step / count;
    const inverse = 1 - t;
    const x = inverse * inverse * x0 + 2 * inverse * t * x1 + t * t * x2;
    const y = inverse * inverse * y0 + 2 * inverse * t * y1 + t * t * y2;
    subpath.points.push(x, y);
    subpath.smooth.push(step === count ? 0 : 1);
  }
}

function flattenCubic(
  subpath: MutableSubpath,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  tolerance: number,
  expansion: Expansion,
): void {
  const first = Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2);
  const second = Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3);
  const deviation = Math.max(first, second) * CUBIC_CHORD_ERROR_FACTOR;
  const count = expand(expansion, curveSegmentCount(deviation, tolerance));
  for (let step = 1; step <= count; step++) {
    const t = step / count;
    const inverse = 1 - t;
    const inverseSquared = inverse * inverse;
    const squared = t * t;
    const x =
      inverseSquared * inverse * x0 +
      3 * inverseSquared * t * x1 +
      3 * inverse * squared * x2 +
      squared * t * x3;
    const y =
      inverseSquared * inverse * y0 +
      3 * inverseSquared * t * y1 +
      3 * inverse * squared * y2 +
      squared * t * y3;
    subpath.points.push(x, y);
    subpath.smooth.push(step === count ? 0 : 1);
  }
}

type Vertices = {
  readonly x: number[];
  readonly y: number[];
  readonly smooth: number[];
};

export function normalizeVertices(
  points: readonly number[],
  smooth: Uint8Array,
  closed: boolean,
): Vertices {
  const x: number[] = [];
  const y: number[] = [];
  const flags: number[] = [];
  for (let index = 0; index + 1 < points.length; index += 2) {
    const px = points[index] ?? 0;
    const py = points[index + 1] ?? 0;
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    const flag = smooth[index / 2] ?? 0;
    const last = x.length - 1;
    if (last >= 0 && x[last] === px && y[last] === py) {
      flags[last] = (flags[last] ?? 0) & flag;
      continue;
    }
    x.push(px);
    y.push(py);
    flags.push(flag);
  }
  if (closed && x.length > 1) {
    const last = x.length - 1;
    if (x[last] === x[0] && y[last] === y[0]) {
      x.pop();
      y.pop();
      flags.pop();
    }
  }
  return { x, y, smooth: flags };
}
