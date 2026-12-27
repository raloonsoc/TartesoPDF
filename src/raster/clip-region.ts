export type Clip = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly maskLeft: number;
  readonly maskTop: number;
  readonly maskWidth: number;
  readonly mask: Float32Array | undefined;
};

export function emptyClip(): Clip {
  return {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    maskLeft: 0,
    maskTop: 0,
    maskWidth: 0,
    mask: undefined,
  };
}

export function isEmptyClip(clip: Clip | undefined): boolean {
  if (clip === undefined) return false;
  return clip.left >= clip.right || clip.top >= clip.bottom;
}

export function clipCoverageAt(clip: Clip, x: number, y: number): number {
  if (x < clip.left || x >= clip.right || y < clip.top || y >= clip.bottom) return 0;
  if (clip.mask === undefined) return 1;
  const index = (y - clip.maskTop) * clip.maskWidth + (x - clip.maskLeft);
  const value = clip.mask[index];
  if (value === undefined) return 0;
  return value;
}
