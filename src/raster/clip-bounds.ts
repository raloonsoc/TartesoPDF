import { type Clip, emptyClip } from './clip-region.ts';
import type { SurfaceSize } from './surface.ts';

export type Bounds = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export function finishMaskedClip(
  bounds: Bounds,
  mask: Float32Array,
  anyCoverage: boolean,
  fullCoverage: boolean,
  maskRepeats: number,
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
    maskRepeats,
    mask,
  };
}

export function boundsClip(bounds: Bounds): Clip {
  return {
    left: bounds.left,
    top: bounds.top,
    right: bounds.right,
    bottom: bounds.bottom,
    maskLeft: 0,
    maskTop: 0,
    maskWidth: 0,
    maskRepeats: 0,
    mask: undefined,
  };
}

export function clipWithBounds(clip: Clip, bounds: Bounds): Clip {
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
    maskRepeats: clip.maskRepeats,
    mask: clip.mask,
  };
}

export function intersectBounds(
  surface: SurfaceSize,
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
