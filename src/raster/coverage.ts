import { type Clip, clipCoverageAt } from './clip-region.ts';
import { compositePixel, type PaintOptions } from './composite.ts';
import type { Edges } from './edge-list.ts';
import { acquireKernel, releaseKernel, type WorkCharge } from './kernel.ts';
import { fillEdgesInRuns } from './run-fill.ts';
import { paintSolidSpan, type SolidInk, solidInk } from './solid-span.ts';
import type { Color, Stripes, Surface } from './surface.ts';

const MAX_CHANNEL = 255;

export type { WorkCharge };

export type CoverageSink = {
  writeRow(
    row: number,
    rowArea: Float64Array,
    rowCover: Float64Array,
    startColumn: number,
    endColumn: number,
  ): void;
};

export function fillEdges(
  surface: Surface,
  edges: Edges,
  evenOdd: boolean,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
  charge?: WorkCharge,
): void {
  if (edges.count === 0) return;
  if (fillEdgesInRuns(surface, edges, evenOdd, color, clip, paint, charge)) return;
  const sink = fillSink(surface, color, clip, paint);
  rasterizeEdges(
    edges,
    evenOdd,
    surface.width,
    surface.height,
    sink,
    clip?.top ?? 0,
    clip?.bottom ?? surface.height,
    charge,
    surface.stripes,
  );
}

export function fillSink(
  surface: Surface,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
): CoverageSink {
  const solid = solidInk(surface, color, paint);
  return {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      if (clip !== undefined && (row < clip.top || row >= clip.bottom)) return;
      writeFillRow(
        surface,
        row,
        rowArea,
        rowCover,
        color,
        startColumn,
        endColumn,
        solid,
        clip,
        paint,
      );
    },
  };
}

export function rasterizeEdges(
  edges: Edges,
  evenOdd: boolean,
  width: number,
  height: number,
  sink: CoverageSink,
  rowStart = 0,
  rowEnd = height,
  charge?: WorkCharge,
  stripes?: Stripes,
): void {
  if (edges.count === 0) return;
  const kernel = acquireKernel();
  try {
    kernel.meter.charge = charge;
    if (!kernel.begin(edges, evenOdd, width, height, rowStart, rowEnd, stripes)) return;
    const { rowArea, rowCover, minColumn, maxColumn } = kernel;
    for (let row = kernel.nextRow(); row >= 0; row = kernel.nextRow()) {
      sink.writeRow(row, rowArea, rowCover, minColumn, maxColumn);
    }
  } finally {
    releaseKernel(kernel);
  }
}

function writeFillRow(
  surface: Surface,
  row: number,
  rowArea: Float64Array,
  rowCover: Float64Array,
  color: Color,
  startColumn: number,
  endColumn: number,
  solid: SolidInk | undefined,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
): void {
  let running = 0;
  const sourceRed = color.red / MAX_CHANNEL;
  const sourceGreen = color.green / MAX_CHANNEL;
  const sourceBlue = color.blue / MAX_CHANNEL;
  for (let column = startColumn; column < endColumn; column++) {
    running += rowCover[column] ?? 0;
    const coverage = running + (rowArea[column] ?? 0);
    if (coverage <= 0) {
      if (running <= 0) column = constantEnd(rowArea, rowCover, column + 1, endColumn) - 1;
      continue;
    }
    if (coverage >= 1 && solid !== undefined) {
      const end = running >= 1 ? constantEnd(rowArea, rowCover, column + 1, endColumn) : column + 1;
      paintSolidSpan(solid, row, column, end, clip);
      column = end - 1;
      continue;
    }
    if (clip !== undefined && (column < clip.left || column >= clip.right)) continue;
    let effective = Math.min(coverage, 1);
    if (clip !== undefined && clip.mask !== undefined) {
      effective *= clipCoverageAt(clip, column, row);
      if (effective <= 0) continue;
    }
    compositePixel(
      surface,
      column,
      row,
      sourceRed,
      sourceGreen,
      sourceBlue,
      1,
      effective,
      paint,
      effective,
      Math.min(coverage, 1),
    );
  }
}

export function constantEnd(
  rowArea: Float64Array,
  rowCover: Float64Array,
  from: number,
  to: number,
): number {
  let end = from;
  while (end < to && rowCover[end] === 0 && rowArea[end] === 0) end++;
  return end;
}
