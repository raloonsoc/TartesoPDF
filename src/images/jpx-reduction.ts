import type { ImageExtent } from './image-extent.ts';
import { type JpxBudget, spendWork } from './jpx-budget.ts';
import type { Frame } from './jpx-channels.ts';
import type { Codestream } from './jpx-codestream.ts';
import { type Area, scaleArea } from './jpx-geometry.ts';
import type { ImageSize } from './jpx-markers.ts';
import type { Plane } from './jpx-plane.ts';
import type { Samples } from './jpx-tile-component.ts';

const AVERAGE_WORK = 4;

export function maxHalvings({ size, main, tiles }: Codestream): number {
  let levels = 0;
  for (const parameters of [main, ...Array.from(tiles.values(), (tile) => tile.parameters)]) {
    levels = Math.max(levels, parameters.style?.levels ?? 0);
    for (const style of parameters.styles.values()) levels = Math.max(levels, style.levels);
  }
  let halvings = 0;
  while (halvings < levels && keepsSamples(size, halvings + 1)) halvings += 1;
  return halvings;
}

function keepsSamples(size: ImageSize, halvings: number): boolean {
  return size.components.every(({ xStep, yStep }) => {
    const { x0, y0, x1, y1 } = componentArea(size, xStep, yStep, halvings).area;
    return x1 > x0 && y1 > y0;
  });
}

function componentArea(size: ImageSize, xStep: number, yStep: number, halvings: number) {
  const shared = Math.min(halvings, trailingZeros(xStep | yStep));
  const own = halvings - shared;
  return { shared, own, area: scaleArea(scaleArea(size, xStep, yStep), 2 ** own, 2 ** own) };
}

export function reducedFrame(
  size: ImageSize,
  halvings: number,
): { readonly frame: Frame; readonly extent: ImageExtent | undefined } {
  const { x0, y0, x1, y1 } = size;
  if (halvings === 0) {
    return { frame: { x0, y0, width: x1 - x0, height: y1 - y0 }, extent: undefined };
  }
  const step = 2 ** halvings;
  const across = reducedAxis(x0, x1, step);
  const down = reducedAxis(y0, y1, step);
  return {
    frame: { x0: across.first, y0: down.first, width: across.count, height: down.count },
    extent: { left: across.left, top: down.left, width: across.extent, height: down.extent },
  };
}

function reducedAxis(start: number, end: number, step: number) {
  const first = Math.floor((start - 0.5 + step / 2) / step);
  const last = Math.ceil((end - 0.5 - step / 2) / step);
  return {
    first,
    count: Math.max(1, last - first + 1),
    left: (start - first * step) / step + 0.5 - 0.5 / step,
    extent: (end - start) / step,
  };
}

export function createPlanes({ size }: Codestream, halvings: number): Plane[] {
  return size.components.map(({ depth, xStep, yStep }) => {
    const { shared, own, area } = componentArea(size, xStep, yStep, halvings);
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
  const half = factor / 2;
  const reduced = scaleArea(area, factor, factor);
  const sourceWidth = area.x1 - area.x0;
  const width = reduced.x1 - reduced.x0;
  spendWork(budget, sourceWidth * (area.y1 - area.y0) * AVERAGE_WORK);
  for (let y = reduced.y0; y < reduced.y1; y++) {
    const top = Math.max(area.y0, y * factor - half);
    const bottom = Math.min(area.y1, y * factor + half + 1);
    for (let x = reduced.x0; x < reduced.x1; x++) {
      const left = Math.max(area.x0, x * factor - half);
      const right = Math.min(area.x1, x * factor + half + 1);
      let sum = 0;
      let total = 0;
      for (let row = top; row < bottom; row++) {
        const start = (row - area.y0) * sourceWidth - area.x0;
        const rowWeight = Math.abs(row - y * factor) === half ? 1 : 2;
        for (let column = left; column < right; column++) {
          const weight = Math.abs(column - x * factor) === half ? rowWeight : 2 * rowWeight;
          sum += (samples[start + column] ?? 0) * weight;
          total += weight;
        }
      }
      const mean = total > 0 ? sum / total : 0;
      samples[(y - reduced.y0) * width + x - reduced.x0] =
        samples instanceof Int32Array ? Math.round(mean) : mean;
    }
  }
  return reduced;
}
