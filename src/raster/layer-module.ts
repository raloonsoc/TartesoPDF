import { NORMAL_BLEND_CODE, separableModeCode } from './blend.ts';
import { lineMemory } from './line-memory.ts';
import { pixelMemory, pixelOperations } from './pixel-module.ts';
import { writeMaskRow } from './soft-mask-row.ts';
import { paintsRow, type Surface } from './surface.ts';
import type { LayerCompositeOptions } from './transparency.ts';

const CHANNELS = 4;
const SOURCE_BYTES = CHANNELS + 1;

export function composeLayerInModule(
  destination: Surface,
  left: number,
  top: number,
  layer: Surface,
  options: LayerCompositeOptions,
): boolean {
  const { opacity, softMask } = options;
  const mode = separableModeCode(options.blendMode);
  if (mode === undefined || options.knockout !== undefined) return false;
  const shape = mode === NORMAL_BLEND_CODE || options.isolated ? undefined : options.sourceShape;
  if (mode !== NORMAL_BLEND_CODE && !options.isolated && shape === undefined) return false;
  if (options.destinationShape !== undefined || options.destinationCoverage !== undefined) {
    return false;
  }
  const target = pixelMemory(destination);
  if (target === undefined) return false;
  const from = Math.max(0, left);
  const count = Math.min(destination.width, left + layer.width) - from;
  if (count <= 0 || !(opacity > 0)) return true;
  const memory = lineMemory(target, count, count * SOURCE_BYTES);
  if (memory === undefined) return false;
  const operations = pixelOperations(target);
  const surfacePixels = destination.width * destination.height;
  const factor = Math.min(opacity, 1);
  const masked = softMask === undefined ? 0 : 1;
  const lastRow = Math.min(destination.height, top + layer.height);
  for (let row = Math.max(0, top); row < lastRow; row++) {
    if (!paintsRow(destination, row)) continue;
    const first = (row - top) * layer.width + from - left;
    const start = first * CHANNELS;
    memory.source.set(layer.pixels.subarray(start, start + count * CHANNELS));
    if (shape !== undefined) {
      memory.source.set(shape.subarray(first, first + count), count * CHANNELS);
    }
    if (softMask !== undefined) writeMaskRow(memory.weights, softMask, from, row);
    const position = row * destination.width + from;
    if (mode !== NORMAL_BLEND_CODE) {
      const shaped = shape === undefined ? 0 : 1;
      operations.mixBytes(count, count, surfacePixels, position, mode, factor, masked, shaped);
    } else if (options.isolated) {
      operations.blendBytes(count, count, surfacePixels, position, factor, masked);
    } else {
      operations.mergeBytes(count, surfacePixels, position, factor, masked);
    }
  }
  return true;
}
