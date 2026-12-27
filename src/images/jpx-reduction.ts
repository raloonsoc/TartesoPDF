import { halvingsFor, MIN_REDUCED_PIXELS, type ScaleRequest } from './image-scale.ts';
import { type JpxBudget, spendWork } from './jpx-budget.ts';
import type { Codestream } from './jpx-codestream.ts';
import { type Area, scaleArea } from './jpx-geometry.ts';
import type { ImageSize } from './jpx-markers.ts';
import type { Plane } from './jpx-plane.ts';
import type { Samples } from './jpx-tile-component.ts';

const AVERAGE_WORK = 4;

export function chooseJpxHalvings(
  { size, main, tiles }: Codestream,
  request: ScaleRequest | undefined,
): number {
  if (request === undefined) return 0;
  const width = size.x1 - size.x0;
  const height = size.y1 - size.y0;
  if (width * height < (request.reduceFrom ?? MIN_REDUCED_PIXELS)) return 0;
  let levels = 0;
  for (const parameters of [main, ...Array.from(tiles.values(), (tile) => tile.parameters)]) {
    levels = Math.max(levels, parameters.style?.levels ?? 0);
    for (const style of parameters.styles.values()) levels = Math.max(levels, style.levels);
  }
  return halvingsFor(width, height, request, levels);
}

export function reducedFrame(size: ImageSize, halvings: number) {
  const { x0, y0, x1, y1 } = scaleArea(size, 2 ** halvings, 2 ** halvings);
  return { x0, y0, width: x1 - x0, height: y1 - y0 };
}

export function createPlanes({ size }: Codestream, halvings: number): Plane[] {
  return size.components.map(({ depth, xStep, yStep }) => {
    const shared = Math.min(halvings, trailingZeros(xStep | yStep));
    const own = halvings - shared;
    const area = scaleArea(scaleArea(size, xStep, yStep), 2 ** own, 2 ** own);
    return {
      ...area,
      depth,
      xStep: xStep >> shared,
      yStep: yStep >> shared,
      halvings: own,
      gridScale: 2 ** halvings,
      grid: size,
      tiles: new Map(),
    };
  });
}

function trailingZeros(value: number): number {
  return 31 - Math.clz32(value & -value);
}

export function averageSamples(
  budget: JpxBudget,
  samples: Samples,
  area: Area,
  halvings: number,
): Area {
  if (halvings === 0) return area;
  const factor = 2 ** halvings;
  const reduced = scaleArea(area, factor, factor);
  const sourceWidth = area.x1 - area.x0;
  const width = reduced.x1 - reduced.x0;
  spendWork(budget, sourceWidth * (area.y1 - area.y0) * AVERAGE_WORK);
  for (let y = reduced.y0; y < reduced.y1; y++) {
    const top = Math.max(area.y0, y * factor);
    const bottom = Math.min(area.y1, (y + 1) * factor);
    for (let x = reduced.x0; x < reduced.x1; x++) {
      const left = Math.max(area.x0, x * factor);
      const right = Math.min(area.x1, (x + 1) * factor);
      let sum = 0;
      for (let row = top; row < bottom; row++) {
        const start = (row - area.y0) * sourceWidth - area.x0;
        for (let column = left; column < right; column++) sum += samples[start + column] ?? 0;
      }
      const count = (bottom - top) * (right - left);
      const mean = count > 0 ? sum / count : 0;
      samples[(y - reduced.y0) * width + x - reduced.x0] =
        samples instanceof Int32Array ? Math.round(mean) : mean;
    }
  }
  return reduced;
}
