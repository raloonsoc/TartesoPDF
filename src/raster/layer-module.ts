import type { RasterSoftMask } from './composite.ts';
import { lineMemory } from './line-memory.ts';
import { pixelMemory, pixelOperations } from './pixel-module.ts';
import { paintsRow, type Surface } from './surface.ts';
import type { LayerCompositeOptions } from './transparency.ts';

const CHANNELS = 4;

export function composeLayerInModule(
  destination: Surface,
  left: number,
  top: number,
  layer: Surface,
  options: LayerCompositeOptions,
): boolean {
  const { opacity, softMask } = options;
  if (options.blendMode !== 'normal' || options.knockout !== undefined) return false;
  if (options.destinationShape !== undefined || options.destinationCoverage !== undefined) {
    return false;
  }
  const target = pixelMemory(destination);
  if (target === undefined) return false;
  const from = Math.max(0, left);
  const count = Math.min(destination.width, left + layer.width) - from;
  if (count <= 0 || !(opacity > 0)) return true;
  const memory = lineMemory(target, count, count * CHANNELS);
  if (memory === undefined) return false;
  const operations = pixelOperations(target);
  const surfacePixels = destination.width * destination.height;
  const factor = Math.min(opacity, 1);
  const masked = softMask === undefined ? 0 : 1;
  const lastRow = Math.min(destination.height, top + layer.height);
  for (let row = Math.max(0, top); row < lastRow; row++) {
    if (!paintsRow(destination, row)) continue;
    const start = ((row - top) * layer.width + from - left) * CHANNELS;
    memory.source.set(layer.pixels.subarray(start, start + count * CHANNELS));
    if (softMask !== undefined) writeMaskRow(memory.weights, softMask, from, row);
    const position = row * destination.width + from;
    if (options.isolated) {
      operations.blendBytes(count, count, surfacePixels, position, factor, masked);
    } else {
      operations.mergeBytes(count, surfacePixels, position, factor, masked);
    }
  }
  return true;
}

function writeMaskRow(
  weights: Float32Array,
  mask: RasterSoftMask,
  left: number,
  row: number,
): void {
  weights.fill(mask.outside ?? 0);
  if (row < mask.top || row >= mask.top + mask.height) return;
  const from = Math.max(left, mask.left);
  const to = Math.min(left + weights.length, mask.left + mask.width);
  if (to <= from) return;
  const start = (row - mask.top) * mask.width - mask.left;
  weights.set(mask.values.subarray(start + from, start + to), from - left);
}
