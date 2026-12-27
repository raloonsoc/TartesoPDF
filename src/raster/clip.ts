import { type Clip, clipCoverageAt, emptyClip } from './clip-region.ts';
import { type CoverageSink, rasterizeEdges, type WorkCharge } from './coverage.ts';
import { buildPathEdges } from './edges.ts';
import type { FillRule } from './fill.ts';
import { type Path, PathVerb } from './path.ts';
import { RasterError } from './raster-error.ts';
import type { Surface } from './surface.ts';

export const MAX_CLIP_MASK_PIXELS = 16 * 1024 * 1024;
export const MAX_CLIP_PATH_SEGMENTS = 250_000;
export const MAX_CLIP_BUDGET_BYTES = 64 * 1024 * 1024;
export const MAX_CLIP_BUDGET_WORK = 2 ** 31;

const BYTES_PER_MASK_PIXEL = 4;
const INTEGER_EPSILON = 1e-7;

export type ClipBudget = {
  remainingMaskBytes: number;
  remainingWork: number;
  readonly charge?: WorkCharge | undefined;
  recent?: RectangleIntersection | undefined;
};

type RectangleIntersection = {
  readonly base: Clip | undefined;
  readonly width: number;
  readonly height: number;
  readonly rectangle: Rectangle;
  readonly clip: Clip;
};

export function createClipBudget(charge?: WorkCharge): ClipBudget {
  return {
    remainingMaskBytes: MAX_CLIP_BUDGET_BYTES,
    remainingWork: MAX_CLIP_BUDGET_WORK,
    charge,
  };
}

type Rectangle = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export function intersectPathClip(
  surface: Surface,
  base: Clip | undefined,
  path: Path,
  rule: FillRule,
  budget?: ClipBudget,
): Clip {
  if (rule !== 'nonzero' && rule !== 'even-odd') {
    throw new RasterError(`Regla de relleno desconocida: ${String(rule)}`);
  }
  if (base !== undefined && (base.left >= base.right || base.top >= base.bottom)) return base;
  let remainingSegments = MAX_CLIP_PATH_SEGMENTS;
  function chargeSegments(count: number): void {
    if (count > remainingSegments) {
      throw new RasterError(`El recorte supera el tope de ${MAX_CLIP_PATH_SEGMENTS} segmentos`);
    }
    remainingSegments -= count;
    if (budget === undefined) return;
    if (count > budget.remainingWork) {
      throw new RasterError('Se agotó el presupuesto de trabajo de recortes de la página');
    }
    budget.remainingWork -= count;
    budget.charge?.(count);
  }
  chargeSegments(path.verbs.length);
  const rectangle = detectAxisAlignedRectangle(path);
  if (rectangle !== undefined) {
    return reuseRectangleClip(surface, base, rectangle, budget);
  }
  if (budget !== undefined && (budget.remainingMaskBytes <= 0 || budget.remainingWork <= 0)) {
    throw new RasterError('Se agotó el presupuesto de recortes de la página');
  }
  const edges = buildPathEdges(path, surface.height, chargeSegments);
  if (edges.count === 0) return emptyClip();
  return intersectEdgesClip(surface, base, edges, rule === 'even-odd', budget);
}

function reuseRectangleClip(
  surface: Surface,
  base: Clip | undefined,
  rectangle: Rectangle,
  budget: ClipBudget | undefined,
): Clip {
  const { width, height } = surface;
  const visible = base ?? { left: 0, top: 0, right: width, bottom: height };
  if (covers(rectangle, visible)) return base ?? boundsClip(visible);
  const recent = budget?.recent;
  if (
    recent !== undefined &&
    recent.base === base &&
    recent.width === width &&
    recent.height === height &&
    sameRectangle(recent.rectangle, rectangle)
  ) {
    return recent.clip;
  }
  const clip = intersectRectangleClip(surface, base, rectangle, budget);
  if (budget !== undefined) budget.recent = { base, width, height, rectangle, clip };
  return clip;
}

function covers(outer: Rectangle, inner: Rectangle): boolean {
  return (
    outer.left <= inner.left &&
    outer.top <= inner.top &&
    outer.right >= inner.right &&
    outer.bottom >= inner.bottom
  );
}

function sameRectangle(first: Rectangle, second: Rectangle): boolean {
  return (
    first.left === second.left &&
    first.top === second.top &&
    first.right === second.right &&
    first.bottom === second.bottom
  );
}

function intersectRectangleClip(
  surface: Surface,
  base: Clip | undefined,
  rectangle: Rectangle,
  budget: ClipBudget | undefined,
): Clip {
  const { left, top, right, bottom } = rectangle;
  if (!(right > left) || !(bottom > top)) return emptyClip();
  if (isNearInteger(left) && isNearInteger(top) && isNearInteger(right) && isNearInteger(bottom)) {
    const bounds = intersectBounds(
      surface,
      base,
      Math.round(left),
      Math.round(top),
      Math.round(right),
      Math.round(bottom),
    );
    if (bounds === undefined) return emptyClip();
    if (base !== undefined && base.mask !== undefined) {
      return clipWithBounds(base, bounds);
    }
    return boundsClip(bounds);
  }
  const bounds = intersectBounds(
    surface,
    base,
    Math.floor(left),
    Math.floor(top),
    Math.ceil(right),
    Math.ceil(bottom),
  );
  if (bounds === undefined) return emptyClip();
  const width = bounds.right - bounds.left;
  const height = bounds.bottom - bounds.top;
  const mask = allocateMask(width, height, width * height, budget);
  let anyCoverage = false;
  let fullCoverage = true;
  for (let row = bounds.top; row < bounds.bottom; row++) {
    const overlapY = Math.min(bottom, row + 1) - Math.max(top, row);
    for (let column = bounds.left; column < bounds.right; column++) {
      if (overlapY <= 0) {
        fullCoverage = false;
        continue;
      }
      const overlapX = Math.min(right, column + 1) - Math.max(left, column);
      if (overlapX <= 0) {
        fullCoverage = false;
        continue;
      }
      let coverage = overlapX * overlapY;
      if (coverage > 1) coverage = 1;
      if (base !== undefined && base.mask !== undefined) {
        coverage *= clipCoverageAt(base, column, row);
      }
      if (coverage <= 0) {
        fullCoverage = false;
        continue;
      }
      if (coverage < 1) fullCoverage = false;
      anyCoverage = true;
      mask[(row - bounds.top) * width + (column - bounds.left)] = coverage;
    }
  }
  return finishMaskedClip(bounds, mask, anyCoverage, fullCoverage);
}

function intersectEdgesClip(
  surface: Surface,
  base: Clip | undefined,
  edges: ReturnType<typeof buildPathEdges>,
  evenOdd: boolean,
  budget: ClipBudget | undefined,
): Clip {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let edge = 0; edge < edges.count; edge++) {
    const x0 = edges.x0[edge] ?? 0;
    const x1 = edges.x1[edge] ?? 0;
    const y0 = edges.y0[edge] ?? 0;
    const y1 = edges.y1[edge] ?? 0;
    if (!Number.isFinite(x0) || !Number.isFinite(x1)) continue;
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue;
    if (x0 < minX) minX = x0;
    if (x1 < minX) minX = x1;
    if (x0 > maxX) maxX = x0;
    if (x1 > maxX) maxX = x1;
    if (y0 < minY) minY = y0;
    if (y1 < minY) minY = y1;
    if (y0 > maxY) maxY = y0;
    if (y1 > maxY) maxY = y1;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return emptyClip();
  if (!Number.isFinite(maxX) || !Number.isFinite(maxY)) return emptyClip();
  const bounds = intersectBounds(
    surface,
    base,
    Math.floor(minX),
    Math.floor(minY),
    Math.ceil(maxX),
    Math.ceil(maxY),
  );
  if (bounds === undefined) return emptyClip();
  const width = bounds.right - bounds.left;
  const height = bounds.bottom - bounds.top;
  const mask = allocateMask(width, height, width * height + edges.count * height, budget);
  const baseMask = base !== undefined && base.mask !== undefined ? base : undefined;
  const sink: CoverageSink = {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      if (row < bounds.top || row >= bounds.bottom) return;
      let running = 0;
      for (let column = startColumn; column < endColumn; column++) {
        running += rowCover[column] ?? 0;
        if (column < bounds.left || column >= bounds.right) continue;
        let coverage = running + (rowArea[column] ?? 0);
        if (coverage <= 0) continue;
        if (coverage > 1) coverage = 1;
        if (baseMask !== undefined) {
          coverage *= clipCoverageAt(baseMask, column, row);
          if (coverage <= 0) continue;
        }
        mask[(row - bounds.top) * width + (column - bounds.left)] = coverage;
      }
    },
  };
  rasterizeEdges(
    edges,
    evenOdd,
    surface.width,
    surface.height,
    sink,
    bounds.top,
    bounds.bottom,
    budget?.charge,
  );
  let anyCoverage = false;
  let fullCoverage = true;
  for (let index = 0; index < mask.length; index++) {
    const value = mask[index] ?? 0;
    if (value > 0) anyCoverage = true;
    if (value < 1) fullCoverage = false;
    if (anyCoverage && !fullCoverage) break;
  }
  return finishMaskedClip(bounds, mask, anyCoverage, fullCoverage);
}

function finishMaskedClip(
  bounds: Bounds,
  mask: Float32Array,
  anyCoverage: boolean,
  fullCoverage: boolean,
): Clip {
  if (!anyCoverage) return emptyClip();
  if (fullCoverage) return boundsClip(bounds);
  return {
    left: bounds.left,
    top: bounds.top,
    right: bounds.right,
    bottom: bounds.bottom,
    maskLeft: bounds.left,
    maskTop: bounds.top,
    maskWidth: bounds.right - bounds.left,
    mask,
  };
}

type Bounds = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

function boundsClip(bounds: Bounds): Clip {
  return {
    left: bounds.left,
    top: bounds.top,
    right: bounds.right,
    bottom: bounds.bottom,
    maskLeft: 0,
    maskTop: 0,
    maskWidth: 0,
    mask: undefined,
  };
}

function clipWithBounds(clip: Clip, bounds: Bounds): Clip {
  if (
    clip.left === bounds.left &&
    clip.top === bounds.top &&
    clip.right === bounds.right &&
    clip.bottom === bounds.bottom
  ) {
    return clip;
  }
  return {
    left: bounds.left,
    top: bounds.top,
    right: bounds.right,
    bottom: bounds.bottom,
    maskLeft: clip.maskLeft,
    maskTop: clip.maskTop,
    maskWidth: clip.maskWidth,
    mask: clip.mask,
  };
}

function intersectBounds(
  surface: Surface,
  base: Clip | undefined,
  left: number,
  top: number,
  right: number,
  bottom: number,
): Bounds | undefined {
  let clippedLeft = clamp(left, 0, surface.width);
  let clippedRight = clamp(right, 0, surface.width);
  let clippedTop = clamp(top, 0, surface.height);
  let clippedBottom = clamp(bottom, 0, surface.height);
  if (base !== undefined) {
    if (base.left > clippedLeft) clippedLeft = base.left;
    if (base.top > clippedTop) clippedTop = base.top;
    if (base.right < clippedRight) clippedRight = base.right;
    if (base.bottom < clippedBottom) clippedBottom = base.bottom;
  }
  if (clippedLeft >= clippedRight || clippedTop >= clippedBottom) return undefined;
  return { left: clippedLeft, top: clippedTop, right: clippedRight, bottom: clippedBottom };
}

function clamp(value: number, minimum: number, maximum: number): number {
  if (value < minimum) return minimum;
  if (value > maximum) return maximum;
  return value;
}

function allocateMask(
  width: number,
  height: number,
  work: number,
  budget: ClipBudget | undefined,
): Float32Array {
  const pixels = width * height;
  if (
    !Number.isSafeInteger(pixels) ||
    pixels <= 0 ||
    pixels > MAX_CLIP_MASK_PIXELS ||
    !Number.isSafeInteger(work)
  ) {
    throw new RasterError(`El recorte supera el tope de ${MAX_CLIP_MASK_PIXELS} píxeles`);
  }
  const bytes = pixels * BYTES_PER_MASK_PIXEL;
  if (budget !== undefined) {
    if (bytes > budget.remainingMaskBytes) {
      throw new RasterError('Se agotó el presupuesto de memoria de recortes de la página');
    }
    if (!Number.isSafeInteger(work) || work < 0 || work > budget.remainingWork) {
      throw new RasterError('Se agotó el presupuesto de trabajo de recortes de la página');
    }
    budget.remainingMaskBytes -= bytes;
    budget.remainingWork -= work;
    budget.charge?.(work);
  }
  return new Float32Array(pixels);
}

function isNearInteger(value: number): boolean {
  return Math.abs(value - Math.round(value)) <= INTEGER_EPSILON;
}

function detectAxisAlignedRectangle(path: Path): Rectangle | undefined {
  const verbs = path.verbs;
  const points = path.points;
  if (verbs.length < 4 || verbs[0] !== PathVerb.move) return undefined;
  const xs: number[] = [];
  const ys: number[] = [];
  let pointIndex = 0;
  let closed = false;
  for (let verbIndex = 0; verbIndex < verbs.length; verbIndex++) {
    const verb = verbs[verbIndex] ?? PathVerb.close;
    if (closed) return undefined;
    if (verb === PathVerb.move) {
      if (verbIndex !== 0) return undefined;
      const x = points[pointIndex] ?? 0;
      const y = points[pointIndex + 1] ?? 0;
      pointIndex += 2;
      xs.push(x);
      ys.push(y);
      continue;
    }
    if (verb === PathVerb.line) {
      const x = points[pointIndex] ?? 0;
      const y = points[pointIndex + 1] ?? 0;
      pointIndex += 2;
      xs.push(x);
      ys.push(y);
      continue;
    }
    if (verb === PathVerb.close) {
      closed = true;
      continue;
    }
    return undefined;
  }
  const count = xs.length;
  if (count < 4) return undefined;
  const dedupX: number[] = [];
  const dedupY: number[] = [];
  for (let index = 0; index < count; index++) {
    const x = xs[index] ?? 0;
    const y = ys[index] ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
    const lastX = dedupX[dedupX.length - 1];
    const lastY = dedupY[dedupY.length - 1];
    if (lastX === x && lastY === y) continue;
    dedupX.push(x);
    dedupY.push(y);
  }
  if (dedupX.length > 1) {
    const firstX = dedupX[0];
    const firstY = dedupY[0];
    const lastX = dedupX[dedupX.length - 1];
    const lastY = dedupY[dedupY.length - 1];
    if (firstX === lastX && firstY === lastY) {
      dedupX.pop();
      dedupY.pop();
    }
  }
  if (dedupX.length !== 4) return undefined;
  let minX = dedupX[0] ?? 0;
  let maxX = minX;
  let minY = dedupY[0] ?? 0;
  let maxY = minY;
  for (let index = 1; index < 4; index++) {
    const x = dedupX[index] ?? 0;
    const y = dedupY[index] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!(maxX > minX) || !(maxY > minY)) return undefined;
  let cornerMask = 0;
  for (let index = 0; index < 4; index++) {
    const x = dedupX[index] ?? 0;
    const y = dedupY[index] ?? 0;
    const onX = x === minX ? 0 : x === maxX ? 1 : -1;
    const onY = y === minY ? 0 : y === maxY ? 1 : -1;
    if (onX < 0 || onY < 0) return undefined;
    const bit = 1 << (onY * 2 + onX);
    if ((cornerMask & bit) !== 0) return undefined;
    cornerMask |= bit;
    const next = (index + 1) % 4;
    const nextX = dedupX[next] ?? 0;
    const nextY = dedupY[next] ?? 0;
    if (x !== nextX && y !== nextY) return undefined;
  }
  if (cornerMask !== 0b1111) return undefined;
  return { left: minX, top: minY, right: maxX, bottom: maxY };
}
