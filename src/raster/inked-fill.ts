import type { Clip } from './clip-region.ts';
import type { CoverageSink, WorkCharge } from './coverage.ts';
import { buildPathEdges } from './edges.ts';
import { acquireKernel, type RasterKernel, releaseKernel } from './kernel.ts';
import type { Path } from './path.ts';
import type { Surface } from './surface.ts';

export function fillInked(
  surface: Surface,
  faded: Path,
  full: Path | undefined,
  ink: number,
  sink: CoverageSink,
  clip: Clip | undefined,
  charge: WorkCharge | undefined,
): void {
  const whole = full === undefined ? faded : joinPaths(full, faded);
  const wholeRows = acquireKernel();
  const fullRows = acquireKernel();
  try {
    const top = clip?.top ?? 0;
    const bottom = clip?.bottom ?? surface.height;
    if (!beginRows(wholeRows, whole, surface, top, bottom, charge)) return;
    const hasFull = full !== undefined && beginRows(fullRows, full, surface, top, bottom, charge);
    let fullRow = hasFull ? fullRows.nextRow() : -1;
    const coverage = new Float64Array(surface.width);
    const noCover = new Float64Array(surface.width + 1);
    for (let row = wholeRows.nextRow(); row >= 0; row = wholeRows.nextRow()) {
      while (fullRow >= 0 && fullRow < row) fullRow = fullRows.nextRow();
      const { minColumn, maxColumn } = wholeRows;
      weighRow(coverage, ink, wholeRows, fullRow === row ? fullRows : undefined);
      sink.writeRow(row, coverage, noCover, minColumn, maxColumn);
    }
  } finally {
    releaseKernel(fullRows);
    releaseKernel(wholeRows);
  }
}

function beginRows(
  kernel: RasterKernel,
  path: Path,
  { width, height, stripes }: Surface,
  top: number,
  bottom: number,
  charge: WorkCharge | undefined,
): boolean {
  const edges = buildPathEdges(path, height);
  if (edges.count === 0) return false;
  kernel.meter.charge = charge;
  return kernel.begin(edges, false, width, height, top, bottom, stripes);
}

function weighRow(
  coverage: Float64Array,
  ink: number,
  whole: RasterKernel,
  full: RasterKernel | undefined,
): void {
  const { rowArea, rowCover, minColumn, maxColumn } = whole;
  const fullStart = full?.minColumn ?? maxColumn;
  const fullEnd = full?.maxColumn ?? maxColumn;
  let running = 0;
  let fullRunning = 0;
  for (let column = minColumn; column < maxColumn; column++) {
    running += rowCover[column] ?? 0;
    const total = Math.min(Math.max(running + (rowArea[column] ?? 0), 0), 1);
    let solid = 0;
    if (full !== undefined && column >= fullStart && column < fullEnd) {
      fullRunning += full.rowCover[column] ?? 0;
      solid = Math.min(Math.max(fullRunning + (full.rowArea[column] ?? 0), 0), total);
    }
    coverage[column] = solid + ink * (total - solid);
  }
}

function joinPaths(first: Path, second: Path): Path {
  const verbs = new Uint8Array(first.verbs.length + second.verbs.length);
  verbs.set(first.verbs);
  verbs.set(second.verbs, first.verbs.length);
  const points = new Float64Array(first.points.length + second.points.length);
  points.set(first.points);
  points.set(second.points, first.points.length);
  return { verbs, points };
}
