import { type Clip, clipCoverageAt, isSolidInside } from './clip-region.ts';
import type { Surface } from './surface.ts';

const CHANNELS = 4;
const ALPHA = 3;

export function clipLayer(
  layer: Surface,
  left: number,
  top: number,
  clip: Clip | undefined,
): Surface {
  const { width, height } = layer;
  if (clip === undefined || containsWhole(clip, left, top, left + width, top + height)) {
    return layer;
  }
  const pixels = new Uint8ClampedArray(layer.pixels);
  for (let index = 0; index < width * height; index++) {
    const position = index * CHANNELS + ALPHA;
    const alpha = pixels[position] ?? 0;
    if (alpha === 0) continue;
    const column = index % width;
    const row = (index - column) / width;
    pixels[position] = alpha * clipCoverageAt(clip, left + column, top + row);
  }
  return { ...layer, pixels };
}

function containsWhole(
  clip: Clip,
  left: number,
  top: number,
  right: number,
  bottom: number,
): boolean {
  if (left < clip.left || top < clip.top || right > clip.right || bottom > clip.bottom) {
    return false;
  }
  return clip.mask === undefined || isSolidInside(clip, left, top, right, bottom);
}
