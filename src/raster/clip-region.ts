export type Clip = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly maskLeft: number;
  readonly maskTop: number;
  readonly maskWidth: number;
  readonly maskRepeats: number;
  readonly mask: Float32Array | undefined;
};

export function maskRowIndex({ maskTop, maskRepeats }: Clip, row: number): number {
  const index = row - maskTop;
  return index > 1 ? Math.max(1, index - maskRepeats) : index;
}

export function maskRowStart(clip: Clip, row: number): number {
  return maskRowIndex(clip, row) * clip.maskWidth - clip.maskLeft;
}

export function emptyClip(): Clip {
  return {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    maskLeft: 0,
    maskTop: 0,
    maskWidth: 0,
    maskRepeats: 0,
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
  const value = clip.mask[maskRowStart(clip, y) + x];
  if (value === undefined) return 0;
  return value;
}
