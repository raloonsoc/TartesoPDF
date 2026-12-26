import { type Edges, edgeXAt, MAX_CROSSING_PAIRS, processBand, type Scanner } from './band.ts';
import { sortEvents } from './sort.ts';
import type { Color, Surface } from './surface.ts';

const MINIMUM_SCRATCH_CAPACITY = 16;
const CHANNELS = 4;
const MAX_CHANNEL = 255;

export function fillEdges(surface: Surface, edges: Edges, evenOdd: boolean, color: Color): void {
  const { width, height, pixels } = surface;
  if (edges.count === 0) return;

  const rowHead = new Int32Array(height).fill(-1);
  const nextEdge = new Int32Array(edges.count).fill(-1);
  const endRow = new Int32Array(edges.count);
  for (let edge = 0; edge < edges.count; edge++) {
    const y0 = edges.y0[edge] ?? 0;
    const y1 = edges.y1[edge] ?? 0;
    if (y1 <= 0 || y0 >= height) continue;
    const start = y0 <= 0 ? 0 : Math.floor(y0);
    const end = y1 >= height ? height : Math.ceil(y1);
    if (start >= end) continue;
    endRow[edge] = end;
    nextEdge[edge] = rowHead[start] ?? -1;
    rowHead[start] = edge;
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
  const splitYs = new Float64Array(MAX_CROSSING_PAIRS);
  const rowArea = new Float64Array(width);
  const rowCover = new Float64Array(width + 1);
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
  };

  let activeCount = 0;
  for (let row = 0; row < height; row++) {
    for (let edge = rowHead[row] ?? -1; edge !== -1; edge = nextEdge[edge] ?? -1) {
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

    rowArea.fill(0);
    rowCover.fill(0);

    if (sweepCount > 0 || eventCount > 0) {
      if (eventCount > 1) sortEvents(eventY, eventEdge, eventKind, eventCount);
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

    blendRow(pixels, row, width, rowArea, rowCover, color);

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
}

function blendRow(
  pixels: Uint8ClampedArray,
  row: number,
  width: number,
  rowArea: Float64Array,
  rowCover: Float64Array,
  color: Color,
): void {
  const rowOffset = row * width * CHANNELS;
  let running = 0;
  for (let column = 0; column < width; column++) {
    running += rowCover[column] ?? 0;
    const coverage = running + (rowArea[column] ?? 0);
    if (coverage <= 0) continue;
    if (coverage >= 1) {
      const pixel = rowOffset + column * CHANNELS;
      pixels[pixel] = color.red;
      pixels[pixel + 1] = color.green;
      pixels[pixel + 2] = color.blue;
      pixels[pixel + 3] = MAX_CHANNEL;
      continue;
    }
    const pixel = rowOffset + column * CHANNELS;
    const red = pixels[pixel] ?? 0;
    const green = pixels[pixel + 1] ?? 0;
    const blue = pixels[pixel + 2] ?? 0;
    pixels[pixel] = Math.round(red + (color.red - red) * coverage);
    pixels[pixel + 1] = Math.round(green + (color.green - green) * coverage);
    pixels[pixel + 2] = Math.round(blue + (color.blue - blue) * coverage);
    pixels[pixel + 3] = MAX_CHANNEL;
  }
}

function growInt32(source: Int32Array, used: number): Int32Array<ArrayBuffer> {
  const target = new Int32Array(source.length * 2);
  target.set(source.subarray(0, used));
  return target;
}
