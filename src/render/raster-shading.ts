import type { PaintState, ShadingPaintSource } from '../content/draw-target.ts';
import { clipCoverageAt, isEmptyClip } from '../raster/clip-region.ts';
import { compositePixel, type PaintOptions } from '../raster/composite.ts';
import { paintSourceArea } from '../raster/fill-source.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import { paintsRow, type Surface } from '../raster/surface.ts';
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
const CHANNELS = 4;
const MAX_CHANNEL = 255;

export function paintFrameShading(
  state: SharedRenderState,
  frame: Frame,
  source: ShadingPaintSource,
  paint?: PaintState,
): void {
  if (frame.canvas === undefined || isEmptyClip(frame.clip)) return;
  const surface = frame.canvas.surface(state.charge);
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
    const { painted, area } = createShadingFill(
      source,
      frame.originX,
      frame.originY,
      state.paintSources,
      paintArea(state, frame, () => bounds),
    );
    if (paintSourceArea(surface, painted, area, clip, options, state.charge)) return;
    const target: ShadingTarget = { state, surface, clip, area, options };
    if (painted.sampleSpan === undefined) paintByPixel(target, painted);
    else paintByRow(target, painted.sampleSpan.bind(painted));
  } catch (error) {
    throw rasterFailure(error, 'No se pudo pintar el sombreado');
  }
}

type ShadingTarget = {
  readonly state: SharedRenderState;
  readonly surface: Surface;
  readonly clip: Frame['clip'];
  readonly area: PixelWindow;
  readonly options: PaintOptions | undefined;
};

function paintByPixel(target: ShadingTarget, pixels: PixelSource): void {
  const { state, surface, clip, area, options } = target;
  const sample = new Float64Array(4);
  const words = new Int32Array(Math.max(0, area.right - area.left));
  const bytes = new Uint8Array(words.buffer);
  for (let row = area.top; row < area.bottom; row++) {
    state.charge(words.length * SHADING_PIXEL_WORK);
    if (!paintsRow(surface, row)) continue;
    pixels.readRow?.(row, area.left, words);
    for (let column = area.left; column < area.right; column++) {
      let coverage = 1;
      if (clip?.mask !== undefined) {
        coverage = clipCoverageAt(clip, column, row);
        if (coverage <= 0) continue;
      }
      if (pixels.readRow === undefined) pixels.sample(column + 0.5, row + 0.5, sample);
      else unpackColor(bytes, column - area.left, sample);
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
}

function unpackColor(bytes: Uint8Array, index: number, sample: Float64Array): void {
  for (let channel = 0; channel < CHANNELS; channel++) {
    sample[channel] = (bytes[CHANNELS * index + channel] ?? 0) / MAX_CHANNEL;
  }
}

function paintByRow(
  target: ShadingTarget,
  sampleSpan: NonNullable<PixelSource['sampleSpan']>,
): void {
  const { state, surface, clip, area, options } = target;
  const width = Math.max(0, area.right - area.left);
  const points = new Float64Array(2 * width);
  const columns = new Int32Array(width);
  const coverages = new Float64Array(width);
  const samples = new Float64Array(4 * width);
  for (let row = area.top; row < area.bottom; row++) {
    state.charge(width * SHADING_PIXEL_WORK);
    if (!paintsRow(surface, row)) continue;
    let pending = 0;
    for (let column = area.left; column < area.right; column++) {
      let coverage = 1;
      if (clip?.mask !== undefined) {
        coverage = clipCoverageAt(clip, column, row);
        if (coverage <= 0) continue;
      }
      points[2 * pending] = column + 0.5;
      points[2 * pending + 1] = row + 0.5;
      columns[pending] = column;
      coverages[pending] = coverage;
      pending++;
    }
    sampleSpan(points, pending, samples);
    for (let index = 0; index < pending; index++) {
      const alpha = samples[4 * index + 3] ?? 0;
      if (!(alpha > 0)) continue;
      compositePixel(
        surface,
        columns[index] ?? 0,
        row,
        samples[4 * index] ?? 0,
        samples[4 * index + 1] ?? 0,
        samples[4 * index + 2] ?? 0,
        alpha,
        coverages[index] ?? 0,
        options,
      );
    }
  }
}
