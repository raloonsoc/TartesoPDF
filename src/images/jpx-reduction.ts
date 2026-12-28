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
  const sharedX = Math.min(halvings, trailingZeros(xStep));
  const sharedY = Math.min(halvings, trailingZeros(yStep));
  const halvingsX = halvings - sharedX;
  const halvingsY = halvings - sharedY;
  const area = scaleArea(scaleArea(size, xStep, yStep), 2 ** halvingsX, 2 ** halvingsY);
  return { sharedX, sharedY, halvingsX, halvingsY, area };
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
    const { sharedX, sharedY, halvingsX, halvingsY, area } = componentArea(
      size,
      xStep,
      yStep,
      halvings,
    );
    return {
      x0: area.x0,
      y0: area.y0,
      x1: area.x1,
      y1: area.y1,
      depth,
      xStep: xStep >> sharedX,
      yStep: yStep >> sharedY,
      halvingsX,
      halvingsY,
      gridScale: 2 ** halvings,
      grid: size,
      tiles: new Map(),
    };
  });
}

function trailingZeros(value: number): number {
  return 31 - Math.clz32(value & -value);
}

export function averageWork(area: Area, halvingsX: number, halvingsY: number): number {
  if (halvingsX === 0 && halvingsY === 0) return 0;
  return (area.x1 - area.x0) * (area.y1 - area.y0) * AVERAGE_WORK;
}

export function averageSamples(
  budget: JpxBudget,
  samples: Samples,
  area: Area,
  halvingsX: number,
  halvingsY: number,
): Area {
  if (halvingsX === 0 && halvingsY === 0) return area;
  const factorX = 2 ** halvingsX;
  const factorY = 2 ** halvingsY;
  const halfX = factorX >> 1;
  const halfY = factorY >> 1;
  const reduced = scaleArea(area, factorX, factorY);
  const sourceWidth = area.x1 - area.x0;
  const width = reduced.x1 - reduced.x0;
  spendWork(budget, averageWork(area, halvingsX, halvingsY));
  for (let y = reduced.y0; y < reduced.y1; y++) {
    const top = Math.max(area.y0, y * factorY - halfY);
    const bottom = Math.min(area.y1, y * factorY + halfY + 1);
    for (let x = reduced.x0; x < reduced.x1; x++) {
      const left = Math.max(area.x0, x * factorX - halfX);
      const right = Math.min(area.x1, x * factorX + halfX + 1);
      let sum = 0;
      let total = 0;
      for (let row = top; row < bottom; row++) {
        const start = (row - area.y0) * sourceWidth - area.x0;
        const rowWeight = halfY > 0 && Math.abs(row - y * factorY) === halfY ? 1 : 2;
        for (let column = left; column < right; column++) {
          const edge = halfX > 0 && Math.abs(column - x * factorX) === halfX;
          const weight = edge ? rowWeight : 2 * rowWeight;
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
