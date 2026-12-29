import { CHANNEL_MAX } from './color-space.ts';
import type { FormBBox } from './form-geometry.ts';
import type { ShadingHeader } from './shading.ts';

export function outsideShadingBBox(bbox: FormBBox | undefined, x: number, y: number): boolean {
  if (bbox === undefined) return false;
  return x < bbox.left || x > bbox.right || y < bbox.bottom || y > bbox.top;
}

export function backgroundSample(
  shading: ShadingHeader,
  allowBackground: boolean,
  out: Float64Array,
): boolean {
  if (!allowBackground || shading.background === undefined || shading.colorSpace.kind === 'none') {
    return clearSample(out);
  }
  out[0] = shading.background.red / CHANNEL_MAX;
  out[1] = shading.background.green / CHANNEL_MAX;
  out[2] = shading.background.blue / CHANNEL_MAX;
  out[3] = 1;
  return true;
}

export function clearSample(out: Float64Array): boolean {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;
  return false;
}
