import { type Clip, clipCoverageAt } from './clip-region.ts';
import { compositePixel, type PaintOptions } from './composite.ts';
import type { Edges } from './edge-list.ts';
import { acquireKernel, releaseKernel, type WorkCharge } from './kernel.ts';
import type { Color, Stripes, Surface } from './surface.ts';

const MAX_CHANNEL = 255;
const CHANNELS = 4;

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
  return {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      writeFillRow(surface, row, rowArea, rowCover, color, startColumn, endColumn, clip, paint);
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
    kernel.charge = charge;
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
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
): void {
  if (clip !== undefined && (row < clip.top || row >= clip.bottom)) return;
  let running = 0;
  const sourceRed = color.red / MAX_CHANNEL;
  const sourceGreen = color.green / MAX_CHANNEL;
  const sourceBlue = color.blue / MAX_CHANNEL;
  const opaque = paint === undefined && clip?.mask === undefined;
  const pixels = surface.pixels;
  const rowStart = row * surface.width;
  for (let column = startColumn; column < endColumn; column++) {
    running += rowCover[column] ?? 0;
    const coverage = running + (rowArea[column] ?? 0);
    if (coverage <= 0) continue;
    if (coverage >= 1 && opaque) {
      if (clip !== undefined && (column < clip.left || column >= clip.right)) continue;
      const offset = (rowStart + column) * CHANNELS;
      pixels[offset] = color.red;
      pixels[offset + 1] = color.green;
      pixels[offset + 2] = color.blue;
      pixels[offset + 3] = MAX_CHANNEL;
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
