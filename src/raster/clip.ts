import {
  type Bounds,
  boundsClip,
  clipWithBounds,
  finishMaskedClip,
  intersectBounds,
} from './clip-bounds.ts';
import {
  allocateMask,
  chargeClipWork,
  type ClipBudget,
  findRecent,
  forgetRecent,
  releaseMask,
  storeRecent,
} from './clip-budget.ts';
import { narrowMaskClip } from './clip-narrow.ts';
import {
  covers,
  detectAxisAlignedRectangle,
  isNearInteger,
  type Rectangle,
} from './clip-rectangle.ts';
import { type Clip, clipCoverageAt, emptyClip } from './clip-region.ts';
import { type CoverageSink, rasterizeEdges } from './coverage.ts';
import type { Edges } from './edge-list.ts';
import { buildPathEdges } from './edges.ts';
import type { FillRule } from './fill.ts';
import type { Path } from './path.ts';
import { RasterError } from './raster-error.ts';
import type { SurfaceSize } from './surface.ts';

export const MAX_CLIP_PATH_SEGMENTS = 250_000;

export type PathClip = {
  readonly clip: Clip;
  readonly owned: boolean;
};

export function intersectPathClip(
  surface: SurfaceSize,
  base: Clip | undefined,
  path: Path,
  rule: FillRule,
  budget?: ClipBudget,
  reusable = false,
): PathClip {
  if (rule !== 'nonzero' && rule !== 'even-odd') {
    throw new RasterError(`Regla de relleno desconocida: ${String(rule)}`);
  }
  if (base !== undefined && (base.left >= base.right || base.top >= base.bottom)) {
    return { clip: base, owned: reusable };
  }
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
  const evenOdd = rule === 'even-odd';
  const rectangle = detectAxisAlignedRectangle(path);
  if (rectangle !== undefined && !(reusable && narrowsInPlace(base, rectangle))) {
    const intersected = reuseRectangleClip(surface, base, rectangle, budget, reusable);
    if (reusable) releaseReplaced(base, intersected.clip, budget);
    return intersected;
  }
  if (budget !== undefined && budget.remainingWork <= 0) {
    throw new RasterError('Se agotó el presupuesto de recortes de la página');
  }
  const edges = buildPathEdges(path, surface.height, chargeSegments);
  if (edges.count === 0) return emptiedClip(base, reusable, budget);
  if (base === undefined || base.mask === undefined) {
    const clip = intersectEdgesClip(surface, base, edges, evenOdd, budget);
    return { clip, owned: clip.mask !== undefined };
  }
  const region = edgesRegion(surface, base, edges);
  if (region === undefined) return emptiedClip(base, reusable, budget);
  if (budget !== undefined) forgetRecent(budget);
  const owned = reusable ? { ...base, mask: base.mask } : copyMask(base, region, budget);
  let clip: Clip | undefined;
  try {
    clip = narrowMaskClip(owned, edges, evenOdd, region, surface.width, surface.height, (units) =>
      chargeClipWork(budget, units),
    );
  } finally {
    if (!reusable && clip?.mask !== owned.mask) releaseMask(budget, owned.mask);
  }
  if (reusable) releaseReplaced(base, clip, budget);
  return { clip, owned: clip.mask === owned.mask };
}

function narrowsInPlace(base: Clip | undefined, rectangle: Rectangle): boolean {
  if (base === undefined || base.mask === undefined) return false;
  if (covers(rectangle, base)) return false;
  const { left, top, right, bottom } = rectangle;
  if (!(right > left) || !(bottom > top)) return false;
  return !(
    isNearInteger(left) &&
    isNearInteger(top) &&
    isNearInteger(right) &&
    isNearInteger(bottom)
  );
}

function emptiedClip(
  base: Clip | undefined,
  reusable: boolean,
  budget: ClipBudget | undefined,
): PathClip {
  const clip = emptyClip();
  if (reusable) releaseReplaced(base, clip, budget);
  return { clip, owned: false };
}

function releaseReplaced(base: Clip | undefined, clip: Clip, budget: ClipBudget | undefined): void {
  if (base?.mask !== clip.mask) releaseMask(budget, base?.mask);
}

function copyMask(
  base: Clip & { readonly mask?: Float32Array | undefined },
  region: Bounds,
  budget: ClipBudget | undefined,
): Clip & { readonly mask: Float32Array } {
  const width = region.right - region.left;
  const height = region.bottom - region.top;
  const mask = allocateMask(width, height, width * height, budget);
  const source = base.mask;
  if (source !== undefined) {
    for (let row = region.top; row < region.bottom; row++) {
      const start = (row - base.maskTop) * base.maskWidth + region.left - base.maskLeft;
      mask.set(source.subarray(start, start + width), (row - region.top) * width);
    }
  }
  return { ...region, maskLeft: region.left, maskTop: region.top, maskWidth: width, mask };
}

function reuseRectangleClip(
  surface: SurfaceSize,
  base: Clip | undefined,
  rectangle: Rectangle,
  budget: ClipBudget | undefined,
  reusable: boolean,
): PathClip {
  const { width, height } = surface;
  const visible = base ?? { left: 0, top: 0, right: width, bottom: height };
  if (covers(rectangle, visible)) return { clip: base ?? boundsClip(visible), owned: reusable };
  const recent = findRecent(budget, base, width, height, rectangle);
  if (recent !== undefined) return { clip: recent, owned: false };
  const clip = intersectRectangleClip(surface, base, rectangle, budget);
  if (budget === undefined) {
    return { clip, owned: clip.mask !== undefined && clip.mask !== base?.mask };
  }
  storeRecent(budget, { base, width, height, rectangle, clip });
  return { clip, owned: false };
}

function intersectRectangleClip(
  surface: SurfaceSize,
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
  return keptClip(finishMaskedClip(bounds, mask, anyCoverage, fullCoverage), mask, budget);
}

function keptClip(clip: Clip, mask: Float32Array, budget: ClipBudget | undefined): Clip {
  if (clip.mask !== mask) releaseMask(budget, mask);
  return clip;
}

function edgesRegion(
  surface: SurfaceSize,
  base: Clip | undefined,
  edges: Edges,
): Bounds | undefined {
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
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return undefined;
  if (!Number.isFinite(maxX) || !Number.isFinite(maxY)) return undefined;
  return intersectBounds(
    surface,
    base,
    Math.floor(minX),
    Math.floor(minY),
    Math.ceil(maxX),
    Math.ceil(maxY),
  );
}

function intersectEdgesClip(
  surface: SurfaceSize,
  base: Clip | undefined,
  edges: Edges,
  evenOdd: boolean,
  budget: ClipBudget | undefined,
): Clip {
  const bounds = edgesRegion(surface, base, edges);
  if (bounds === undefined) return emptyClip();
  const width = bounds.right - bounds.left;
  const height = bounds.bottom - bounds.top;
  const mask = allocateMask(width, height, width * height + edges.count * height, budget);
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
        mask[(row - bounds.top) * width + (column - bounds.left)] = coverage;
      }
    },
  };
  try {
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
  } catch (error) {
    releaseMask(budget, mask);
    throw error;
  }
  let anyCoverage = false;
  let fullCoverage = true;
  for (let index = 0; index < mask.length; index++) {
    const value = mask[index] ?? 0;
    if (value > 0) anyCoverage = true;
    if (value < 1) fullCoverage = false;
    if (anyCoverage && !fullCoverage) break;
  }
  return keptClip(finishMaskedClip(bounds, mask, anyCoverage, fullCoverage), mask, budget);
}
