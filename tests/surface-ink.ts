import type { Surface } from '../src/raster/surface.ts';

const CHANNELS = 4;
const WHITE = 255;

export type Box = {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
};

export function inkBounds(surface: Surface, box: Box): Box | undefined {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  const startX = Math.max(0, Math.floor(box.left));
  const endX = Math.min(surface.width, Math.ceil(box.right));
  const startY = Math.max(0, Math.floor(box.top));
  const endY = Math.min(surface.height, Math.ceil(box.bottom));
  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      const index = (y * surface.width + x) * CHANNELS;
      const white =
        surface.pixels[index] === WHITE &&
        surface.pixels[index + 1] === WHITE &&
        surface.pixels[index + 2] === WHITE;
      if (white) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
  }
  return right > left ? { left, right, top, bottom } : undefined;
}
