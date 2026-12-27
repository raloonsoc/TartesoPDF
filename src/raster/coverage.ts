import {
  type Edges,
  edgeXAt,
  MAX_CROSSING_PAIRS,
  processBand,
  sampleRow,
  type Scanner,
} from './band.ts';
import { type Clip, clipCoverageAt } from './clip-region.ts';
import { compositePixel, type PaintOptions } from './composite.ts';
import { sortEvents } from './sort.ts';
import type { Color, Surface } from './surface.ts';

const MINIMUM_SCRATCH_CAPACITY = 16;
const MAX_ROW_WORK = 4096;
const MAX_CHANNEL = 255;
const ROW_EDGE_WORK = 16;

type Bounds = {
  readonly minRow: number;
  readonly maxRow: number;
  readonly minColumn: number;
  readonly maxColumn: number;
};

type RowScratch = {
  readonly rowArea: Float64Array;
  readonly rowCover: Float64Array;
  readonly splitYs: Float64Array;
};

let spareRowScratch: RowScratch | undefined;

export type WorkCharge = (units: number) => void;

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
  const sink: CoverageSink = {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      writeFillRow(surface, row, rowArea, rowCover, color, startColumn, endColumn, clip, paint);
    },
  };
  rasterizeEdges(
    edges,
    evenOdd,
    surface.width,
    surface.height,
    sink,
    clip?.top ?? 0,
    clip?.bottom ?? surface.height,
    charge,
  );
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
): void {
  if (edges.count === 0) return;
  const bounds = computeBounds(edges, width, height);
  if (bounds === undefined) return;
  const minRow = Math.max(bounds.minRow, rowStart);
  const maxRow = Math.min(bounds.maxRow, rowEnd);
  if (maxRow <= minRow) return;
  const { minColumn, maxColumn } = bounds;
  const rowSpan = maxRow - minRow;

  const rowHead = new Int32Array(rowSpan).fill(-1);
  const nextEdge = new Int32Array(edges.count).fill(-1);
  const endRow = new Int32Array(edges.count);
  for (let edge = 0; edge < edges.count; edge++) {
    const y0 = edges.y0[edge] ?? 0;
    const y1 = edges.y1[edge] ?? 0;
    const topY = Math.max(y0, minRow);
    const bottomY = Math.min(y1, maxRow);
    if (!(bottomY > topY)) continue;
    const topX = edgeXAt(edges, edge, topY);
    const bottomX = edgeXAt(edges, edge, bottomY);
    if (!Number.isFinite(topX) || !Number.isFinite(bottomX)) continue;
    if (Math.min(topX, bottomX) >= width) continue;
    let start = y0 <= 0 ? 0 : Math.floor(y0);
    if (start < minRow) start = minRow;
    let end = y1 >= height ? height : Math.ceil(y1);
    if (end > maxRow) end = maxRow;
    if (start >= end) continue;
    const bucket = start - minRow;
    if (bucket < 0 || bucket >= rowSpan) continue;
    endRow[edge] = end;
    nextEdge[edge] = rowHead[bucket] ?? -1;
    rowHead[bucket] = edge;
  }

  let capacity = MINIMUM_SCRATCH_CAPACITY;
  let activeEdges = new Int32Array(capacity);
  let rowEdges = new Int32Array(capacity);
  let sweepActive = new Int32Array(capacity);
  let bandEdges = new Int32Array(capacity);
  let keys = new Float64Array(capacity);
  let xTop = new Float64Array(capacity);
  let xBottom = new Float64Array(capacity);
  let eventY = new Float64Array(capacity * 2);
  let eventEdge = new Int32Array(capacity * 2);
  let eventKind = new Int8Array(capacity * 2);
  const scratch = takeRowScratch(width);
  const { rowArea, rowCover, splitYs } = scratch;
  const rowPos = new Int32Array(edges.count);
  const scanner: Scanner = {
    edges,
    width,
    evenOdd,
    rowArea,
    rowCover,
    bandEdges,
    keys,
    xTop,
    xBottom,
    splitYs,
    charge,
  };

  let activeCount = 0;
  for (let rowOffset = 0; rowOffset < rowSpan; rowOffset++) {
    const row = minRow + rowOffset;
    for (let edge = rowHead[rowOffset] ?? -1; edge !== -1; edge = nextEdge[edge] ?? -1) {
      if (activeCount === activeEdges.length) {
        activeEdges = growInt32(activeEdges, activeCount);
      }
      activeEdges[activeCount] = edge;
      activeCount++;
    }

    let rowCount = 0;
    for (let index = 0; index < activeCount; index++) {
      const edge = activeEdges[index] ?? 0;
      const y0 = edges.y0[edge] ?? 0;
      const y1 = edges.y1[edge] ?? 0;
      const topY = Math.max(y0, row);
      const bottomY = Math.min(y1, row + 1);
      const topX = edgeXAt(edges, edge, topY);
      const bottomX = edgeXAt(edges, edge, bottomY);
      if (!Number.isFinite(topX) || !Number.isFinite(bottomX)) continue;
      if (topX >= width && bottomX >= width) continue;
      if (rowCount === rowEdges.length) {
        rowEdges = growInt32(rowEdges, rowCount);
      }
      rowEdges[rowCount] = edge;
      rowCount++;
    }

    if (rowCount > 0) {
      charge?.(rowCount * ROW_EDGE_WORK + maxColumn - minColumn);
      if (rowCount > capacity) {
        while (capacity < rowCount) capacity *= 2;
        sweepActive = new Int32Array(capacity);
        bandEdges = new Int32Array(capacity);
        keys = new Float64Array(capacity);
        xTop = new Float64Array(capacity);
        xBottom = new Float64Array(capacity);
        eventY = new Float64Array(capacity * 2);
        eventEdge = new Int32Array(capacity * 2);
        eventKind = new Int8Array(capacity * 2);
        scanner.bandEdges = bandEdges;
        scanner.keys = keys;
        scanner.xTop = xTop;
        scanner.xBottom = xBottom;
      }

      let sweepCount = 0;
      let eventCount = 0;
      for (let index = 0; index < rowCount; index++) {
        const edge = rowEdges[index] ?? 0;
        const y0 = edges.y0[edge] ?? 0;
        const y1 = edges.y1[edge] ?? 0;
        if (y0 <= row) {
          rowPos[edge] = sweepCount;
          sweepActive[sweepCount] = edge;
          sweepCount++;
        } else if (y0 < row + 1) {
          eventY[eventCount] = y0;
          eventEdge[eventCount] = edge;
          eventKind[eventCount] = 1;
          eventCount++;
        }
        if (y1 > row && y1 < row + 1) {
          eventY[eventCount] = y1;
          eventEdge[eventCount] = edge;
          eventKind[eventCount] = -1;
          eventCount++;
        }
      }

      rowArea.fill(0, minColumn, maxColumn);
      rowCover.fill(0, minColumn, maxColumn);

      const pairCount = rowCount > 1 ? (rowCount * (rowCount - 1)) / 2 : 0;
      let fallback = pairCount > MAX_CROSSING_PAIRS;
      if (!fallback) {
        if (eventCount > 1) sortEvents(eventY, eventEdge, eventKind, eventCount);
        let bands = 1;
        for (let index = 1; index < eventCount; index++) {
          if ((eventY[index] ?? 0) !== (eventY[index - 1] ?? 0)) bands++;
        }
        fallback = rowCount * bands > MAX_ROW_WORK;
      }
      if (fallback) {
        sampleRow(scanner, rowEdges, rowCount, row);
      } else {
        let eventIndex = 0;
        let bandY = row;
        while (bandY < row + 1) {
          let nextY = row + 1;
          if (eventIndex < eventCount) {
            const candidate = eventY[eventIndex] ?? row + 1;
            if (candidate < nextY) nextY = candidate;
          }
          if (nextY > bandY && sweepCount > 0) {
            processBand(scanner, sweepActive, sweepCount, bandY, nextY, row);
          }
          bandY = nextY;
          while (eventIndex < eventCount && (eventY[eventIndex] ?? 0) <= bandY) {
            const edge = eventEdge[eventIndex] ?? 0;
            const kind = eventKind[eventIndex] ?? 0;
            if (kind > 0) {
              rowPos[edge] = sweepCount;
              sweepActive[sweepCount] = edge;
              sweepCount++;
            } else {
              const position = rowPos[edge] ?? 0;
              const last = sweepCount - 1;
              if (position < sweepCount && position !== last) {
                const moved = sweepActive[last] ?? 0;
                sweepActive[position] = moved;
                rowPos[moved] = position;
              }
              if (position < sweepCount) sweepCount--;
            }
            eventIndex++;
          }
        }
      }

      sink.writeRow(row, rowArea, rowCover, minColumn, maxColumn);
    }

    let write = 0;
    for (let index = 0; index < activeCount; index++) {
      const edge = activeEdges[index] ?? 0;
      if ((endRow[edge] ?? 0) > row + 1) {
        activeEdges[write] = edge;
        write++;
      }
    }
    activeCount = write;
  }
  spareRowScratch = scratch;
}

function takeRowScratch(width: number): RowScratch {
  const spare = spareRowScratch;
  spareRowScratch = undefined;
  if (spare !== undefined && spare.rowArea.length >= width) return spare;
  return {
    rowArea: new Float64Array(width),
    rowCover: new Float64Array(width + 1),
    splitYs: new Float64Array(MAX_CROSSING_PAIRS),
  };
}

function computeBounds(edges: Edges, width: number, height: number): Bounds | undefined {
  let minRow = height;
  let maxRow = 0;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let visibleCount = 0;
  let reachesRight = false;
  for (let edge = 0; edge < edges.count; edge++) {
    const y0 = edges.y0[edge] ?? 0;
    const y1 = edges.y1[edge] ?? 0;
    const topY = Math.max(y0, 0);
    const bottomY = Math.min(y1, height);
    if (!(bottomY > topY)) continue;
    const topX = edgeXAt(edges, edge, topY);
    const bottomX = edgeXAt(edges, edge, bottomY);
    if (!Number.isFinite(topX) || !Number.isFinite(bottomX)) continue;
    const edgeMinX = Math.min(topX, bottomX);
    const edgeMaxX = Math.max(topX, bottomX);
    if (edgeMaxX >= width) reachesRight = true;
    if (edgeMinX >= width) continue;
    const start = y0 <= 0 ? 0 : Math.floor(y0);
    const end = y1 >= height ? height : Math.ceil(y1);
    if (start >= end) continue;
    visibleCount++;
    if (start < minRow) minRow = start;
    if (end > maxRow) maxRow = end;
    if (edgeMinX < minX) minX = edgeMinX;
    const clippedMaxX = Math.min(edgeMaxX, width);
    if (clippedMaxX > maxX) maxX = clippedMaxX;
  }
  if (visibleCount === 0 || maxRow <= minRow) return undefined;
  if (reachesRight) maxX = width;
  const minColumn = clampColumn(Math.floor(minX), width);
  const maxColumn = clampColumn(Math.ceil(maxX), width);
  if (maxColumn <= minColumn) return undefined;
  return { minRow, maxRow, minColumn, maxColumn };
}

function clampColumn(value: number, width: number): number {
  if (value < 0) return 0;
  if (value > width) return width;
  return value;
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
  for (let column = startColumn; column < endColumn; column++) {
    running += rowCover[column] ?? 0;
    const coverage = running + (rowArea[column] ?? 0);
    if (coverage <= 0) continue;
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

function growInt32(source: Int32Array, used: number): Int32Array<ArrayBuffer> {
  const target = new Int32Array(source.length * 2);
  target.set(source.subarray(0, used));
  return target;
}
