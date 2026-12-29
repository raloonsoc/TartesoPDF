import { type Surface, stripedLike } from '../raster/surface.ts';
import {
  allocateShapeMask,
  compositeTransparencyLayer,
  copyTransparencyRegion,
  releaseTransparencyBytes,
  type TransparencyBudget,
  writeLayerShape,
} from '../raster/transparency.ts';
import type { Frame } from './raster-transparency.ts';

export type HiddenBackdrop = {
  readonly parent: Frame;
  readonly left: number;
  readonly top: number;
};

const PLAIN_LAYER = {
  isolated: true,
  opacity: 1,
  blendMode: 'normal',
  softMask: undefined,
  knockout: undefined,
  sourceShape: undefined,
  destinationShape: undefined,
} as const;

export function revealBackdrop(frame: Frame, budget: TransparencyBudget): void {
  const { backdrop, canvas, group } = frame;
  if (backdrop === undefined || canvas === undefined || group === undefined) return;
  revealBackdrop(backdrop.parent, budget);
  const parent = backdrop.parent.canvas?.surface();
  if (parent === undefined) return;
  const layer = canvas.surface();
  const { width, height } = layer;
  const before = budget.remainingBytes;
  const shape = allocateShapeMask(width, height, budget);
  const shapeBytes = before - budget.remainingBytes;
  try {
    const mixed = copyRegion(parent, backdrop, layer, budget);
    compositeTransparencyLayer(mixed, 0, 0, layer, PLAIN_LAYER, budget);
    writeLayerShape(layer, shape);
    layer.pixels.set(mixed.pixels);
  } catch (error) {
    releaseTransparencyBytes(budget, before - budget.remainingBytes);
    throw error;
  }
  releaseTransparencyBytes(budget, before - shapeBytes - budget.remainingBytes);
  canvas.trackShape(shape);
  group.reservedBytes += shapeBytes;
  frame.shape = shape;
  frame.backdrop = undefined;
}

function copyRegion(
  parent: Surface,
  { left, top }: HiddenBackdrop,
  layer: Surface,
  budget: TransparencyBudget,
): Surface {
  const region = copyTransparencyRegion(parent, left, top, layer.width, layer.height, budget);
  return stripedLike(parent, region, top);
}
