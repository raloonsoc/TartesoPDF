import type { Clip } from './clip-region.ts';
import { type CoverageSink, rasterizeEdges, type WorkCharge } from './coverage.ts';
import { buildPathEdges } from './edges.ts';
import type { Path } from './path.ts';
import type { Surface } from './surface.ts';

export type OutlineSource = (emit: (devicePath: Path) => void) => void;

type Bounds = { top: number; bottom: number; left: number; right: number };

export function fillAccumulated(
  surface: Surface,
  faded: OutlineSource,
  full: OutlineSource | undefined,
  ink: number,
  sink: CoverageSink,
  clip: Clip | undefined,
  charge: WorkCharge | undefined,
): void {
  const { width, height } = surface;
  const rowStart = clip?.top ?? 0;
  const rowEnd = clip?.bottom ?? height;
  const bounds: Bounds = { top: rowEnd, bottom: rowStart, left: width, right: 0 };
  const whole = new Float32Array(width * height);
  const solid = full === undefined ? undefined : new Float32Array(width * height);
  const rasterize = (devicePath: Path, masks: readonly Float32Array[]): void => {
    const edges = buildPathEdges(devicePath, height);
    rasterizeEdges(
      edges,
      false,
      width,
      height,
      accumulatingSink(masks, width, bounds),
      rowStart,
      rowEnd,
      charge,
      surface.stripes,
    );
  };
  faded((devicePath) => rasterize(devicePath, [whole]));
  if (full !== undefined && solid !== undefined) {
    full((devicePath) => rasterize(devicePath, [whole, solid]));
  }
  const coverage = new Float64Array(width);
  const noCover = new Float64Array(width + 1);
  const { top, bottom, left, right } = bounds;
  for (let row = top; row < bottom; row++) {
    charge?.(right - left);
    for (let column = left; column < right; column++) {
      const index = row * width + column;
      const total = Math.min(whole[index] ?? 0, 1);
      const inked = Math.min(solid?.[index] ?? 0, total);
      coverage[column] = inked + ink * (total - inked);
    }
    sink.writeRow(row, coverage, noCover, left, right);
  }
}

function accumulatingSink(
  masks: readonly Float32Array[],
  width: number,
  bounds: Bounds,
): CoverageSink {
  return {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      bounds.top = Math.min(bounds.top, row);
      bounds.bottom = Math.max(bounds.bottom, row + 1);
      bounds.left = Math.min(bounds.left, startColumn);
      bounds.right = Math.max(bounds.right, endColumn);
      let running = 0;
      for (let column = startColumn; column < endColumn; column++) {
        running += rowCover[column] ?? 0;
        const covered = Math.min(running + (rowArea[column] ?? 0), 1);
        if (covered <= 0) continue;
        const index = row * width + column;
        for (const mask of masks) mask[index] = (mask[index] ?? 0) + covered;
      }
    },
  };
}
