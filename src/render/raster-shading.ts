import type { PaintState, ShadingPaintSource } from '../content/draw-target.ts';
import { clipCoverageAt, isEmptyClip } from '../raster/clip-region.ts';
import { compositePixel } from '../raster/composite.ts';
import { paintArea } from './frame-paint.ts';
import { paintBounds } from './paint-region.ts';
import { createShadingFill } from './paint-source.ts';
import {
  type Frame,
  rasterFailure,
  resolvePaintOptions,
  type SharedRenderState,
} from './raster-transparency.ts';

const SHADING_PIXEL_WORK = 16;

export function paintFrameShading(
  state: SharedRenderState,
  frame: Frame,
  source: ShadingPaintSource,
  paint?: PaintState,
): void {
  if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
  const surface = frame.surface;
  const clip = frame.clip;
  const bounds = paintBounds(surface, clip);
  if (bounds.left >= bounds.right || bounds.top >= bounds.bottom) return;
  const options = resolvePaintOptions(
    state,
    frame,
    paint?.alpha ?? 1,
    paint?.blendMode ?? 'normal',
    paint?.softMask,
  );
  try {
    const { pixels, area } = createShadingFill(
      source,
      frame.originX,
      frame.originY,
      state.paintSources,
      paintArea(state, frame, () => bounds),
    );
    const sample = new Float64Array(4);
    for (let row = area.top; row < area.bottom; row++) {
      state.charge(Math.max(0, area.right - area.left) * SHADING_PIXEL_WORK);
      for (let column = area.left; column < area.right; column++) {
        let coverage = 1;
        if (clip?.mask !== undefined) {
          coverage = clipCoverageAt(clip, column, row);
          if (coverage <= 0) continue;
        }
        pixels.sample(column + 0.5, row + 0.5, sample);
        if (!((sample[3] ?? 0) > 0)) continue;
        compositePixel(
          surface,
          column,
          row,
          sample[0] ?? 0,
          sample[1] ?? 0,
          sample[2] ?? 0,
          sample[3] ?? 0,
          coverage,
          options,
        );
      }
    }
  } catch (error) {
    throw rasterFailure(error, 'No se pudo pintar el sombreado');
  }
}
