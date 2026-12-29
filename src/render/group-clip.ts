import { type Clip, emptyClip } from '../raster/clip-region.ts';

export type LayerPlacement = {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
};

export function translateClip(
  clip: Clip | undefined,
  { offsetX, offsetY, width, height }: LayerPlacement,
): Clip | undefined {
  if (clip === undefined) return undefined;
  const left = Math.max(0, clip.left - offsetX);
  const top = Math.max(0, clip.top - offsetY);
  const right = Math.min(width, clip.right - offsetX);
  const bottom = Math.min(height, clip.bottom - offsetY);
  if (left >= right || top >= bottom) return emptyClip();
  if (clip.mask === undefined && left === 0 && top === 0 && right === width && bottom === height) {
    return undefined;
  }
  return {
    left,
    top,
    right,
    bottom,
    maskLeft: clip.maskLeft - offsetX,
    maskTop: clip.maskTop - offsetY,
    maskWidth: clip.maskWidth,
    maskRepeats: clip.maskRepeats,
    mask: clip.mask,
  };
}
