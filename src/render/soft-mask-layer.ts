import type { DrawTarget, SoftMaskHandle, SoftMaskOptions } from '../content/draw-target.ts';
import { PdfError } from '../cos/pdf-error.ts';
import {
  clipMask,
  luminanceOf,
  transferMask,
  transferValue,
  turnIntoMask,
} from '../raster/mask-values.ts';
import { RasterError } from '../raster/raster-error.ts';
import {
  createSurface,
  createTransparentSurface,
  type Surface,
  stripedLike,
} from '../raster/surface.ts';
import {
  chargeTransparencyBudget,
  releaseTransparencyBytes,
  type TransparencyBudget,
  validateTransparencyLayer,
} from '../raster/transparency.ts';
import type { DetachedPaint, DetachedPainter } from './frame-paint.ts';
import { replaceMask } from './mask-reservation.ts';
import {
  chargeLayerWork,
  rasterFailure,
  type SharedRenderState,
  type TargetState,
} from './raster-transparency.ts';

const CHANNELS = 4;

export function createSoftMask(
  frames: TargetState['frames'],
  state: SharedRenderState,
  paintDetached: DetachedPainter,
  paintMask: (target: DrawTarget) => void,
  options: SoftMaskOptions,
): SoftMaskHandle {
  const frame = frames[frames.length - 1];
  if (frame === undefined || frame.canvas === undefined) return storeEmptyMask(state);
  const { extent } = frame.canvas;
  const bounds = options.bounds;
  if (
    !Number.isFinite(bounds.left) ||
    !Number.isFinite(bounds.top) ||
    !Number.isFinite(bounds.right) ||
    !Number.isFinite(bounds.bottom)
  ) {
    throw new PdfError('Los límites de la máscara suave no son finitos');
  }
  const frameRight = frame.originX + extent.width;
  const frameBottom = frame.originY + extent.height;
  const left = Math.max(frame.originX, Math.floor(bounds.left));
  const top = Math.max(frame.originY, Math.floor(bounds.top));
  const right = Math.min(frameRight, Math.ceil(bounds.right));
  const bottom = Math.min(frameBottom, Math.ceil(bounds.bottom));
  const outside = outsideMaskValue(options);
  if (right <= left || bottom <= top) return storeEmptyMask(state, outside);
  const width = right - left;
  const height = bottom - top;
  chargeLayerWork(state, width, height);
  const budget = state.transparencyBudget;
  const layerBytes = width * height * CHANNELS;
  let maskSurface: Surface;
  try {
    chargeMaskBudget(budget, validateTransparencyLayer(width, height));
    maskSurface =
      options.kind === 'alpha'
        ? createTransparentSurface(width, height)
        : createSurface(width, height, options.backdrop);
  } catch (error) {
    throw rasterFailure(error, 'No se pudo crear la máscara suave');
  }
  maskSurface = stripedLike(extent, maskSurface, top - frame.originY);
  let painted: DetachedPaint;
  try {
    painted = paintDetached(maskSurface, left, top, paintMask);
  } catch (error) {
    releaseTransparencyBytes(budget, 2 * layerBytes);
    throw rasterFailure(error, 'No se pudo dibujar la máscara suave');
  }
  const { clip } = painted;
  const values = turnIntoMask(painted.surface, options.kind);
  if (options.transfer !== undefined) transferMask(values, options.transfer);
  if (clip !== undefined) clipMask(values, maskSurface, clip, outside);
  releaseTransparencyBytes(budget, layerBytes);
  replaceMask(frame.masks, budget, layerBytes);
  const handle: SoftMaskHandle = { kind: 'soft-mask' };
  state.masks.set(handle, { left, top, width, height, values, outside });
  return handle;
}

function chargeMaskBudget(budget: TransparencyBudget, pixels: number): void {
  const bytes = pixels * CHANNELS * 2;
  const work = pixels * 2;
  if (!Number.isSafeInteger(bytes) || !Number.isSafeInteger(work)) {
    throw new RasterError('La máscara suave supera el tamaño máximo');
  }
  chargeTransparencyBudget(budget, bytes, work);
}

function outsideMaskValue(options: SoftMaskOptions): number {
  const value = options.kind === 'alpha' ? 0 : luminanceOf(options.backdrop);
  return options.transfer === undefined ? value : transferValue(options.transfer, value);
}

function storeEmptyMask(state: SharedRenderState, outside = 0): SoftMaskHandle {
  const handle: SoftMaskHandle = { kind: 'soft-mask' };
  state.masks.set(handle, {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    values: new Float32Array(0),
    outside,
  });
  return handle;
}
