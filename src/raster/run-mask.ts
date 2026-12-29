import type { Edges } from './edge-list.ts';
import { acquireKernel, releaseKernel, type WorkCharge } from './kernel.ts';
import type { SurfaceSize } from './surface.ts';

const ROW_BITS = 0x7fff_ffff;
const MIN_COPIED_CELLS = 16;

type MaskRegion = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export function coverMask(
  mask: Float32Array,
  region: MaskRegion,
  edges: Edges,
  evenOdd: boolean,
  { width, height }: SurfaceSize,
  charge: WorkCharge | undefined,
): void {
  const kernel = acquireKernel();
  try {
    kernel.meter.charge = charge;
    if (!kernel.begin(edges, evenOdd, width, height, region.top, region.bottom, undefined)) return;
    let row = 0;
    for (let runs = kernel.nextRuns(); runs.length > 0; runs = kernel.nextRuns()) {
      row = writeRuns(mask, region, runs, row);
    }
  } finally {
    releaseKernel(kernel);
  }
}

function writeRuns(
  mask: Float32Array,
  { left, top, right }: MaskRegion,
  runs: Float32Array,
  firstRow: number,
): number {
  const heads = new Int32Array(runs.buffer, runs.byteOffset, runs.length);
  const width = right - left;
  let row = firstRow;
  let position = 0;
  while (position < heads.length) {
    const head = heads[position++] ?? 0;
    if (head < 0) {
      row = head & ROW_BITS;
      continue;
    }
    const shape = heads[position++] ?? 0;
    const length = shape >> 1;
    const first = position;
    const constant = (shape & 1) === 1;
    position += constant ? 1 : length;
    const from = Math.max(head, left);
    const to = Math.min(head + length, right);
    if (from >= to) continue;
    const start = (row - top) * width - left;
    if (constant) {
      mask.fill(runs[first] ?? 0, start + from, start + to);
    } else if (to - from >= MIN_COPIED_CELLS) {
      mask.set(runs.subarray(first + from - head, first + to - head), start + from);
    } else {
      for (let column = from; column < to; column++) {
        mask[start + column] = runs[first + column - head] ?? 0;
      }
    }
  }
  return row;
}
