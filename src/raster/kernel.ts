import type { Edges } from './edge-list.ts';
import { KERNEL_CODE } from './kernel-code.ts';
import {
  ARRAY_NAMES,
  type ArrayName,
  MAX_CROSSING_PAIRS,
  MAX_KERNEL_PAGES,
  PAGE_BYTES,
} from './kernel-layout.ts';
import { RasterError } from './raster-error.ts';

export type WorkCharge = (units: number) => void;

const RETAINED_KERNEL_BYTES = 64 * 1024 * 1024;
const MAX_IDLE_KERNELS = 4;
const HEADER_BYTES = 8;
const ALIGNMENT = 8;
const MINIMUM_EDGE_CAPACITY = 16;

type Capacity = { readonly edges: number; readonly width: number; readonly height: number };

type Exports = {
  readonly memory: WebAssembly.Memory;
  readonly configure: (...offsets: number[]) => void;
  readonly begin: (
    edgeCount: number,
    width: number,
    height: number,
    evenOdd: number,
    rowStart: number,
    rowEnd: number,
  ) => number;
  readonly nextRow: () => number;
};

function checkedExports(exports: object): Exports {
  const { memory, configure, begin, nextRow } = exports as Partial<Record<keyof Exports, unknown>>;
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof configure !== 'function' ||
    typeof begin !== 'function' ||
    typeof nextRow !== 'function'
  ) {
    throw new RasterError('El módulo de rasterizado no exporta lo que se esperaba');
  }
  return { memory, configure, begin, nextRow } as Exports;
}

function arrayBytes(capacity: Capacity): Readonly<Record<ArrayName, number>> {
  const { edges, width, height } = capacity;
  const doubles = edges * 8;
  const integers = edges * 4;
  return {
    x0: doubles,
    y0: doubles,
    x1: doubles,
    y1: doubles,
    direction: edges,
    rowArea: width * 8,
    rowCover: (width + 1) * 8,
    splitYs: MAX_CROSSING_PAIRS * 8,
    rowHead: height * 4,
    nextEdge: integers,
    endRow: integers,
    rowPos: integers,
    activeEdges: integers,
    rowEdges: integers,
    sweepActive: integers,
    bandEdges: integers,
    keys: doubles,
    xTop: doubles,
    xBottom: doubles,
    eventY: doubles * 2,
    eventEdge: integers * 2,
    eventKind: integers * 2,
  };
}

let compiled: WebAssembly.Module | undefined;

function compiledModule(): WebAssembly.Module {
  compiled ??= new WebAssembly.Module(Uint8Array.fromBase64(KERNEL_CODE));
  return compiled;
}

export class RasterKernel {
  charge: WorkCharge | undefined;
  private readonly exports: Exports;
  private capacity: Capacity = { edges: 0, width: 0, height: 0 };
  private header = new Int32Array(0);
  private edgeViews = emptyEdgeViews();
  rowArea = new Float64Array(0);
  rowCover = new Float64Array(0);

  constructor() {
    const instance = new WebAssembly.Instance(compiledModule(), {
      env: { charge: (units: number) => this.charge?.(units) },
    });
    this.exports = checkedExports(instance.exports);
  }

  get byteLength(): number {
    return this.exports.memory.buffer.byteLength;
  }

  get minColumn(): number {
    return this.header[0] ?? 0;
  }

  get maxColumn(): number {
    return this.header[1] ?? 0;
  }

  begin(
    edges: Edges,
    evenOdd: boolean,
    width: number,
    height: number,
    rowStart: number,
    rowEnd: number,
  ): boolean {
    this.reserve(edges.count, width, height);
    const views = this.edgeViews;
    views.x0.set(leading(edges.x0, edges.count));
    views.y0.set(leading(edges.y0, edges.count));
    views.x1.set(leading(edges.x1, edges.count));
    views.y1.set(leading(edges.y1, edges.count));
    views.direction.set(
      edges.direction.length === edges.count
        ? edges.direction
        : edges.direction.subarray(0, edges.count),
    );
    return this.exports.begin(edges.count, width, height, evenOdd ? 1 : 0, rowStart, rowEnd) !== 0;
  }

  nextRow(): number {
    return this.exports.nextRow();
  }

  private reserve(edgeCount: number, width: number, height: number): void {
    const current = this.capacity;
    if (edgeCount <= current.edges && width <= current.width && height <= current.height) return;
    let edges = Math.max(current.edges, MINIMUM_EDGE_CAPACITY);
    while (edges < edgeCount) edges *= 2;
    this.layOut({
      edges,
      width: Math.max(width, current.width),
      height: Math.max(height, current.height),
    });
  }

  private layOut(capacity: Capacity): void {
    const sizes = arrayBytes(capacity);
    let end = HEADER_BYTES;
    const offsets = ARRAY_NAMES.map((name) => {
      const offset = end;
      end += Math.ceil(sizes[name] / ALIGNMENT) * ALIGNMENT;
      return offset;
    });
    const pages = Math.ceil(end / PAGE_BYTES);
    if (pages > MAX_KERNEL_PAGES) {
      throw new RasterError(
        `El relleno necesita más de ${MAX_KERNEL_PAGES * PAGE_BYTES} bytes de trabajo`,
      );
    }
    const linear = this.exports.memory;
    const missing = pages - linear.buffer.byteLength / PAGE_BYTES;
    if (missing > 0) linear.grow(missing);
    this.exports.configure(...offsets);
    const at = (name: ArrayName): number => offsets[ARRAY_NAMES.indexOf(name)] ?? 0;
    const buffer = linear.buffer;
    this.header = new Int32Array(buffer, 0, HEADER_BYTES / 4);
    this.edgeViews = {
      x0: new Float64Array(buffer, at('x0'), capacity.edges),
      y0: new Float64Array(buffer, at('y0'), capacity.edges),
      x1: new Float64Array(buffer, at('x1'), capacity.edges),
      y1: new Float64Array(buffer, at('y1'), capacity.edges),
      direction: new Int8Array(buffer, at('direction'), capacity.edges),
    };
    this.rowArea = new Float64Array(buffer, at('rowArea'), capacity.width);
    this.rowCover = new Float64Array(buffer, at('rowCover'), capacity.width + 1);
    this.capacity = capacity;
  }
}

function emptyEdgeViews() {
  return {
    x0: new Float64Array(0),
    y0: new Float64Array(0),
    x1: new Float64Array(0),
    y1: new Float64Array(0),
    direction: new Int8Array(0),
  };
}

function leading(values: Float64Array, count: number): Float64Array {
  return values.length === count ? values : values.subarray(0, count);
}

const idle: RasterKernel[] = [];

export function acquireKernel(): RasterKernel {
  return idle.pop() ?? new RasterKernel();
}

export function releaseKernel(kernel: RasterKernel): void {
  kernel.charge = undefined;
  if (kernel.byteLength > RETAINED_KERNEL_BYTES || idle.length >= MAX_IDLE_KERNELS) return;
  idle.push(kernel);
}
