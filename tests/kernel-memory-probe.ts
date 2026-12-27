import { type CoverageSink, rasterizeEdges } from '../src/raster/coverage.ts';
import type { Edges } from '../src/raster/edge-list.ts';

const HIDDEN_EDGES = 200_000;
const PAGE_BYTES = 65536;

type Segment = { readonly x: number; readonly direction: number };

function verticalEdges(segments: readonly Segment[], top: number, bottom: number): Edges {
  return {
    x0: Float64Array.from(segments, (segment) => segment.x),
    y0: new Float64Array(segments.length).fill(top),
    x1: Float64Array.from(segments, (segment) => segment.x),
    y1: new Float64Array(segments.length).fill(bottom),
    direction: Int8Array.from(segments, (segment) => segment.direction),
    count: segments.length,
  };
}

const hidden: Segment[] = Array.from({ length: HIDDEN_EDGES }, () => ({ x: 20, direction: 1 }));
const square: Segment[] = [
  { x: 2, direction: 1 },
  { x: 4, direction: -1 },
];

let grownPages = 0;
const grow = WebAssembly.Memory.prototype.grow;
WebAssembly.Memory.prototype.grow = function (this: WebAssembly.Memory, pages: number) {
  grownPages += pages;
  return grow.call(this, pages);
};

function draw(edges: Edges, width = 16, rowStart = 0) {
  const charges: number[] = [];
  const covered: number[] = [];
  const sink: CoverageSink = {
    writeRow(_row, rowArea, rowCover, startColumn, endColumn) {
      let running = 0;
      let total = 0;
      for (let column = startColumn; column < endColumn; column++) {
        running += rowCover[column] ?? 0;
        total += running + (rowArea[column] ?? 0);
      }
      covered.push(total);
    },
  };
  rasterizeEdges(edges, false, width, 4, sink, rowStart, 4, (units) => charges.push(units));
  return { rows: covered.length, charges, covered };
}

function failure(sabotage: () => () => void, width: number) {
  const restore = sabotage();
  let caught: unknown;
  try {
    draw(verticalEdges(square, 0, 4), width);
  } catch (error) {
    caught = error;
  }
  restore();
  const cause = caught instanceof Error ? caught.cause : undefined;
  return {
    name: caught instanceof Error ? caught.name : undefined,
    cause: cause instanceof Error ? cause.name : undefined,
    rowsAfterwards: draw(verticalEdges(square, 0, 4), width).rows,
  };
}

function refuseGrowth(): () => void {
  const patched = WebAssembly.Memory.prototype.grow;
  WebAssembly.Memory.prototype.grow = () => {
    throw new RangeError('Sin memoria');
  };
  return () => {
    WebAssembly.Memory.prototype.grow = patched;
  };
}

function refuseInstance(): () => void {
  const original = WebAssembly.Instance;
  WebAssembly.Instance = new Proxy(original, {
    construct() {
      throw new RangeError('Sin memoria');
    },
  });
  return () => {
    WebAssembly.Instance = original;
  };
}

function measured(edges: Edges, rowStart = 0) {
  const { rows, charges } = draw(edges, 16, rowStart);
  return { grownBytes: grownPages * PAGE_BYTES, rows, charges };
}

const scenarios: Readonly<Record<string, () => unknown>> = {
  grow: () => failure(refuseGrowth, 2 ** 20),
  instance: () => failure(refuseInstance, 16),
  invisible: () => measured(verticalEdges(hidden, 0, 4)),
  clipped: () => measured(verticalEdges([...square, ...hidden], 0, 1), 2),
  'mostly-invisible': () => {
    const result = draw(verticalEdges([...square, ...hidden], 0, 4));
    return { grownBytes: grownPages * PAGE_BYTES, ...result };
  },
};

process.stdout.write(JSON.stringify(scenarios[process.argv[2] ?? '']?.()));
