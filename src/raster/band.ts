import { sortEdgesByKey, sortNumbers } from './sort.ts';

export type Edges = {
  readonly x0: Float64Array;
  readonly y0: Float64Array;
  readonly x1: Float64Array;
  readonly y1: Float64Array;
  readonly direction: Int8Array;
  readonly count: number;
};

export type Scanner = {
  readonly edges: Edges;
  readonly width: number;
  readonly evenOdd: boolean;
  readonly rowArea: Float64Array;
  readonly rowCover: Float64Array;
  bandEdges: Int32Array;
  keys: Float64Array;
  xTop: Float64Array;
  xBottom: Float64Array;
  readonly splitYs: Float64Array;
  readonly charge: ((units: number) => void) | undefined;
};

export const MAX_CROSSING_PAIRS = 2048;
const HALF = 0.5;
const ROW_SAMPLES = 16;
const SAMPLE_HEIGHT = 1 / ROW_SAMPLES;

export function processBand(
  scanner: Scanner,
  active: Int32Array,
  activeCount: number,
  ya: number,
  yb: number,
  row: number,
): void {
  const { edges, bandEdges, xTop, xBottom, splitYs } = scanner;
  for (let index = 0; index < activeCount; index++) {
    const edge = active[index] ?? 0;
    bandEdges[index] = edge;
    xTop[index] = edgeXAt(edges, edge, ya);
    xBottom[index] = edgeXAt(edges, edge, yb);
  }

  let splitCount = 0;
  for (let first = 0; first < activeCount; first++) {
    const topFirst = xTop[first] ?? 0;
    const bottomFirst = xBottom[first] ?? 0;
    for (let second = first + 1; second < activeCount; second++) {
      const topDifference = topFirst - (xTop[second] ?? 0);
      const bottomDifference = bottomFirst - (xBottom[second] ?? 0);
      const crosses =
        (topDifference < 0 && bottomDifference > 0) || (topDifference > 0 && bottomDifference < 0);
      if (!crosses) continue;
      const fraction = topDifference / (topDifference - bottomDifference);
      const crossingY = ya + fraction * (yb - ya);
      if (crossingY > ya && crossingY < yb && splitCount < splitYs.length) {
        splitYs[splitCount] = crossingY;
        splitCount++;
      }
    }
  }

  if (splitCount > 0) sortNumbers(splitYs, splitCount);
  let start = ya;
  for (let index = 0; index < splitCount; index++) {
    const crossingY = splitYs[index] ?? yb;
    if (crossingY > start) {
      processSubBand(scanner, active, activeCount, start, crossingY, row);
      start = crossingY;
    }
  }
  if (yb > start) processSubBand(scanner, active, activeCount, start, yb, row);
}

function processSubBand(
  scanner: Scanner,
  active: Int32Array,
  activeCount: number,
  ya: number,
  yb: number,
  row: number,
): void {
  const center = (ya + yb) / 2;
  const { edges, bandEdges, keys } = scanner;
  for (let index = 0; index < activeCount; index++) {
    const edge = active[index] ?? 0;
    bandEdges[index] = edge;
    keys[index] = edgeXAt(edges, edge, center);
  }
  sortEdgesByKey(bandEdges, keys, activeCount);

  if (scanner.evenOdd) {
    let parity = 0;
    for (let index = 0; index < activeCount; index++) {
      parity ^= 1;
      const edge = bandEdges[index] ?? 0;
      contributeEdge(scanner, edge, ya, yb, row, parity === 1 ? 1 : -1);
    }
    return;
  }

  let winding = 0;
  for (let index = 0; index < activeCount; index++) {
    const edge = bandEdges[index] ?? 0;
    const before = winding;
    winding += edges.direction[edge] ?? 0;
    if (before === 0 && winding !== 0) {
      contributeEdge(scanner, edge, ya, yb, row, 1);
    } else if (before !== 0 && winding === 0) {
      contributeEdge(scanner, edge, ya, yb, row, -1);
    }
  }
}

export function sampleRow(
  scanner: Scanner,
  rowEdges: Int32Array,
  rowCount: number,
  row: number,
): void {
  const { edges, bandEdges, keys } = scanner;
  for (let sample = 0; sample < ROW_SAMPLES; sample++) {
    const centerY = row + (sample + 0.5) * SAMPLE_HEIGHT;
    const startT = sample * SAMPLE_HEIGHT;
    const endT = startT + SAMPLE_HEIGHT;
    let count = 0;
    for (let index = 0; index < rowCount; index++) {
      const edge = rowEdges[index] ?? 0;
      const y0 = edges.y0[edge] ?? 0;
      const y1 = edges.y1[edge] ?? 0;
      if (y0 <= centerY && centerY < y1) {
        bandEdges[count] = edge;
        keys[count] = edgeXAt(edges, edge, centerY);
        count++;
      }
    }
    if (count === 0) continue;
    scanner.charge?.(count);
    sortEdgesByKey(bandEdges, keys, count);
    if (scanner.evenOdd) {
      let parity = 0;
      for (let index = 0; index < count; index++) {
        parity ^= 1;
        const x = keys[index] ?? 0;
        const sign = parity === 1 ? 1 : -1;
        addSampleEdge(scanner, x, startT, endT, sign);
      }
      continue;
    }
    let winding = 0;
    for (let index = 0; index < count; index++) {
      const edge = bandEdges[index] ?? 0;
      const before = winding;
      winding += edges.direction[edge] ?? 0;
      const x = keys[index] ?? 0;
      if (before === 0 && winding !== 0) {
        addSampleEdge(scanner, x, startT, endT, 1);
      } else if (before !== 0 && winding === 0) {
        addSampleEdge(scanner, x, startT, endT, -1);
      }
    }
  }
}

function addSampleEdge(
  scanner: Scanner,
  x: number,
  startT: number,
  endT: number,
  sign: number,
): void {
  const clamped = clampX(x, scanner.width);
  distributePiece(scanner, startT, endT, clamped, clamped, sign);
}

function contributeEdge(
  scanner: Scanner,
  edge: number,
  ya: number,
  yb: number,
  row: number,
  sign: number,
): void {
  const { edges, width } = scanner;
  const xa = edgeXAt(edges, edge, ya);
  const xb = edgeXAt(edges, edge, yb);
  if (!Number.isFinite(xa) || !Number.isFinite(xb)) return;
  const t0 = ya - row;
  const t1 = yb - row;
  const clampedA = clampX(xa, width);
  const clampedB = clampX(xb, width);
  const deltaX = xb - xa;
  if (deltaX === 0) {
    distributePiece(scanner, t0, t1, clampedA, clampedB, sign);
    return;
  }
  const timePerX = (t1 - t0) / deltaX;
  const zeroCrossing = (xa < 0 && xb > 0) || (xa > 0 && xb < 0) ? t0 - xa * timePerX : Number.NaN;
  const widthCrossing =
    (xa < width && xb > width) || (xa > width && xb < width)
      ? t0 + (width - xa) * timePerX
      : Number.NaN;
  const hasZero = zeroCrossing > t0 && zeroCrossing < t1;
  const hasWidth = widthCrossing > t0 && widthCrossing < t1;
  if (hasZero && hasWidth) {
    if (zeroCrossing < widthCrossing) {
      distributePiece(scanner, t0, zeroCrossing, clampedA, 0, sign);
      distributePiece(scanner, zeroCrossing, widthCrossing, 0, width, sign);
      distributePiece(scanner, widthCrossing, t1, width, clampedB, sign);
    } else {
      distributePiece(scanner, t0, widthCrossing, clampedA, width, sign);
      distributePiece(scanner, widthCrossing, zeroCrossing, width, 0, sign);
      distributePiece(scanner, zeroCrossing, t1, 0, clampedB, sign);
    }
    return;
  }
  if (hasZero) {
    distributePiece(scanner, t0, zeroCrossing, clampedA, 0, sign);
    distributePiece(scanner, zeroCrossing, t1, 0, clampedB, sign);
    return;
  }
  if (hasWidth) {
    distributePiece(scanner, t0, widthCrossing, clampedA, width, sign);
    distributePiece(scanner, widthCrossing, t1, width, clampedB, sign);
    return;
  }
  distributePiece(scanner, t0, t1, clampedA, clampedB, sign);
}

function distributePiece(
  scanner: Scanner,
  tStart: number,
  tEnd: number,
  xStart: number,
  xEnd: number,
  sign: number,
): void {
  if (!(tEnd > tStart)) return;
  const { width, rowArea, rowCover } = scanner;
  if (xStart >= width && xEnd >= width) return;

  if (xStart === xEnd) {
    const dt = tEnd - tStart;
    const cell = Math.floor(xStart);
    rowArea[cell] = (rowArea[cell] ?? 0) + sign * dt * (cell + 1 - xStart);
    if (cell + 1 <= width) {
      rowCover[cell + 1] = (rowCover[cell + 1] ?? 0) + sign * dt;
    }
    return;
  }

  const spanX = xEnd - xStart;
  const spanT = tEnd - tStart;
  if (xStart < xEnd) {
    let cell = Math.floor(xStart);
    let currentT = tStart;
    let currentX = xStart;
    while (cell < width) {
      const boundary = cell + 1;
      let pieceT: number;
      let pieceX: number;
      if (xEnd <= boundary) {
        pieceT = tEnd;
        pieceX = xEnd;
      } else {
        pieceT = tStart + ((boundary - xStart) / spanX) * spanT;
        pieceX = boundary;
      }
      const dt = pieceT - currentT;
      if (dt > 0) {
        rowArea[cell] =
          (rowArea[cell] ?? 0) + sign * dt * (boundary - currentX + (boundary - pieceX)) * HALF;
        rowCover[cell + 1] = (rowCover[cell + 1] ?? 0) + sign * dt;
      }
      currentT = pieceT;
      currentX = pieceX;
      if (currentT >= tEnd) break;
      cell++;
    }
    return;
  }

  let cell = Math.ceil(xStart) - 1;
  if (cell >= width) cell = width - 1;
  let currentT = tStart;
  let currentX = xStart;
  while (cell >= 0) {
    let pieceT: number;
    let pieceX: number;
    if (xEnd >= cell) {
      pieceT = tEnd;
      pieceX = xEnd;
    } else {
      pieceT = tStart + ((cell - xStart) / spanX) * spanT;
      pieceX = cell;
    }
    const dt = pieceT - currentT;
    if (dt > 0) {
      rowArea[cell] =
        (rowArea[cell] ?? 0) + sign * dt * (cell + 1 - currentX + (cell + 1 - pieceX)) * HALF;
      rowCover[cell + 1] = (rowCover[cell + 1] ?? 0) + sign * dt;
    }
    currentT = pieceT;
    currentX = pieceX;
    if (currentT >= tEnd) break;
    cell--;
  }
}

function clampX(x: number, width: number): number {
  if (x <= 0) return 0;
  if (x >= width) return width;
  return x;
}

export function edgeXAt(edges: Edges, index: number, y: number): number {
  const y0 = edges.y0[index] ?? 0;
  const y1 = edges.y1[index] ?? 0;
  const x0 = edges.x0[index] ?? 0;
  const x1 = edges.x1[index] ?? 0;
  const span = y1 - y0;
  if (!(span > 0)) return x0;
  const t = (y - y0) / span;
  if (!Number.isFinite(t) || t <= 0) return x0;
  if (t >= 1) return x1;
  const difference = x1 - x0;
  if (Number.isFinite(difference)) return x0 + difference * t;
  return x0 * (1 - t) + x1 * t;
}
