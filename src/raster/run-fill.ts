import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import type { Edges } from './edge-list.ts';
import { acquireKernel, releaseKernel, type WorkCharge } from './kernel.ts';
import { blendsPlainly, pixelMemory, pixelOperations } from './pixel-module.ts';
import { packWord } from './pixel-words.ts';
import type { Color, Surface } from './surface.ts';

const MAX_WIDTH = 16_000;

export function fillEdgesInRuns(
  surface: Surface,
  edges: Edges,
  evenOdd: boolean,
  color: Color,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
  charge: WorkCharge | undefined,
): boolean {
  const { width, height, stripes } = surface;
  const target = pixelMemory(surface);
  if (target === undefined || width > MAX_WIDTH || !blendsPlainly(paint)) return false;
  const top = clip?.top ?? 0;
  const bottom = clip?.bottom ?? height;
  const word = packWord(color.red, color.green, color.blue, 0);
  const kernel = acquireKernel();
  try {
    kernel.meter.charge = charge;
    if (!kernel.begin(edges, evenOdd, width, height, top, bottom, stripes)) return true;
    const { paintRuns } = pixelOperations(target);
    target.clip = clip;
    for (let runs = kernel.nextRuns(); runs.length > 0; runs = kernel.nextRuns()) {
      target.cells.set(runs);
      paintRuns(
        runs.length,
        word,
        paint?.opacity ?? 1,
        width,
        height,
        clip?.left ?? 0,
        top,
        clip?.right ?? width,
        bottom,
        clip?.mask === undefined ? 0 : 1,
      );
    }
  } finally {
    target.clip = undefined;
    releaseKernel(kernel);
  }
  return true;
}
