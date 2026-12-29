import type { Edges } from './edge-list.ts';
import { KERNEL_CODE } from './kernel-code.ts';
import { RasterError } from './raster-error.ts';
import type { Stripes } from './surface.ts';

export type WorkCharge = (units: number) => void;

const PAGE_BYTES = 65536;
const MAX_KERNEL_PAGES = 32768;
const DOUBLE_BYTES = Float64Array.BYTES_PER_ELEMENT;
const BLOCK_CELLS = 32;
const RETAINED_KERNEL_BYTES = 64 * 1024 * 1024;
const MAX_IDLE_KERNELS = 4;
const MINIMUM_EDGE_CAPACITY = 256;
const DOUBLING_EDGE_LIMIT = 65536;

type Capacity = {
  readonly edges: number;
  readonly active: number;
  readonly width: number;
  readonly height: number;
};

type Exports = {
  readonly memory: WebAssembly.Memory;
  readonly bytesNeeded: (edges: number, active: number, width: number, height: number) => number;
  readonly arrange: (edges: number, active: number, width: number, height: number) => void;
  readonly edgesAddress: () => number;
  readonly cellsAddress: () => number;
  readonly begin: (
    edgeCount: number,
    width: number,
    height: number,
    evenOdd: number,
    rowStart: number,
    rowEnd: number,
    stripeIndex: number,
    stripeCount: number,
    stripeOffset: number,
  ) => number;
  readonly nextRow: () => number;
  readonly nextRuns: () => number;
  readonly runsAddress: () => number;
  readonly minColumn: () => number;
  readonly maxColumn: () => number;
  readonly countVisible: (
    count: number,
    width: number,
    height: number,
    rowStart: number,
    rowEnd: number,
  ) => number;
};

function checkedExports(exports: object): Exports {
  const {
    memory,
    bytes_needed: bytesNeeded,
    arrange,
    edges_address: edgesAddress,
    cells_address: cellsAddress,
    begin,
    next_row: nextRow,
    next_runs: nextRuns,
    runs_address: runsAddress,
    min_column: minColumn,
    max_column: maxColumn,
    count_visible: countVisible,
  } = exports as Readonly<Record<string, unknown>>;
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof bytesNeeded !== 'function' ||
    typeof arrange !== 'function' ||
    typeof edgesAddress !== 'function' ||
    typeof cellsAddress !== 'function' ||
    typeof begin !== 'function' ||
    typeof nextRow !== 'function' ||
    typeof nextRuns !== 'function' ||
    typeof runsAddress !== 'function' ||
    typeof minColumn !== 'function' ||
    typeof maxColumn !== 'function' ||
    typeof countVisible !== 'function'
  ) {
    throw new RasterError('El módulo de rasterizado no exporta lo que se esperaba');
  }
  return {
    memory,
    bytesNeeded,
    arrange,
    edgesAddress,
    cellsAddress,
    begin,
    nextRow,
    nextRuns,
    runsAddress,
    minColumn,
    maxColumn,
    countVisible,
  } as Exports;
}

function allocating<Value>(purpose: string, allocate: () => Value): Value {
  try {
    return allocate();
  } catch (error) {
    throw new RasterError(`No se pudo ${purpose}`, { cause: error });
  }
}

let compiled: WebAssembly.Module | undefined;

function compiledModule(): WebAssembly.Module {
  compiled ??= new WebAssembly.Module(Uint8Array.fromBase64(KERNEL_CODE));
  return compiled;
}

type WorkMeter = { charge: WorkCharge | undefined };

export class RasterKernel {
  readonly meter: WorkMeter;
  private readonly exports: Exports;
  private capacity: Capacity = { edges: 0, active: 0, width: 0, height: 0 };
  private edgeViews = emptyEdgeViews();
  rowArea = new Float64Array(0);
  rowCover = new Float64Array(0);

  constructor() {
    const meter: WorkMeter = { charge: undefined };
    this.meter = meter;
    const instance = allocating(
      'crear el rasterizador',
      () =>
        new WebAssembly.Instance(compiledModule(), {
          env: { charge: (units: number) => meter.charge?.(units) },
        }),
    );
    this.exports = checkedExports(instance.exports);
    this.layOut({
      edges: MINIMUM_EDGE_CAPACITY,
      active: MINIMUM_EDGE_CAPACITY,
      width: 0,
      height: 0,
    });
  }

  get byteLength(): number {
    return this.exports.memory.buffer.byteLength;
  }

  get minColumn(): number {
    return this.exports.minColumn();
  }

  get maxColumn(): number {
    return this.exports.maxColumn();
  }

  begin(
    edges: Edges,
    evenOdd: boolean,
    width: number,
    height: number,
    rowStart: number,
    rowEnd: number,
    stripes: Stripes | undefined,
  ): boolean {
    const current = this.capacity;
    const fits =
      edges.count <= current.active && width <= current.width && height <= current.height;
    if (!fits) {
      const visible = this.countVisible(edges, width, height, rowStart, rowEnd);
      if (visible === 0) return false;
      this.reserve(edges.count, visible, width, height);
    }
    this.load(edges, 0, edges.count);
    return (
      this.exports.begin(
        edges.count,
        width,
        height,
        evenOdd ? 1 : 0,
        rowStart,
        rowEnd,
        stripes?.index ?? 0,
        stripes?.count ?? 1,
        stripes?.offset ?? 0,
      ) !== 0
    );
  }

  nextRow(): number {
    return this.exports.nextRow();
  }

  nextRuns(): Float32Array {
    const { nextRuns, runsAddress, memory } = this.exports;
    const words = nextRuns();
    return new Float32Array(memory.buffer, runsAddress(), words);
  }

  private load(edges: Edges, first: number, end: number): void {
    const views = this.edgeViews;
    views.x0.set(slice(edges.x0, first, end));
    views.y0.set(slice(edges.y0, first, end));
    views.x1.set(slice(edges.x1, first, end));
    views.y1.set(slice(edges.y1, first, end));
    views.direction.set(
      first === 0 && edges.direction.length === end
        ? edges.direction
        : edges.direction.subarray(first, end),
    );
  }

  private countVisible(
    edges: Edges,
    width: number,
    height: number,
    rowStart: number,
    rowEnd: number,
  ): number {
    let visible = 0;
    for (let first = 0; first < edges.count; first += this.capacity.edges) {
      const end = Math.min(edges.count, first + this.capacity.edges);
      this.load(edges, first, end);
      visible += this.exports.countVisible(end - first, width, height, rowStart, rowEnd);
    }
    return visible;
  }

  private reserve(edgeCount: number, visible: number, width: number, height: number): void {
    const current = this.capacity;
    const enough =
      edgeCount <= current.edges &&
      visible <= current.active &&
      width <= current.width &&
      height <= current.height;
    if (enough) return;
    this.layOut({
      edges: grownCapacity(current.edges, edgeCount),
      active: grownCapacity(current.active, visible),
      width: Math.max(width, current.width),
      height: Math.max(height, current.height),
    });
  }

  private layOut(capacity: Capacity): void {
    const { edges, active, width, height } = capacity;
    const pages = Math.ceil(this.exports.bytesNeeded(edges, active, width, height) / PAGE_BYTES);
    if (pages > MAX_KERNEL_PAGES) {
      throw new RasterError(
        `El relleno necesita más de ${MAX_KERNEL_PAGES * PAGE_BYTES} bytes de trabajo`,
      );
    }
    const linear = this.exports.memory;
    const missing = pages - linear.buffer.byteLength / PAGE_BYTES;
    if (missing > 0) {
      allocating('ampliar la memoria del rasterizador', () => linear.grow(missing));
    }
    this.exports.arrange(edges, active, width, height);
    const buffer = linear.buffer;
    const first = this.exports.edgesAddress();
    const coordinates = (index: number) =>
      new Float64Array(buffer, first + index * edges * DOUBLE_BYTES, edges);
    this.edgeViews = {
      x0: coordinates(0),
      y0: coordinates(1),
      x1: coordinates(2),
      y1: coordinates(3),
      direction: new Int8Array(buffer, first + 4 * edges * DOUBLE_BYTES, edges),
    };
    const cells = (Math.floor(width / BLOCK_CELLS) + 1) * BLOCK_CELLS;
    const area = this.exports.cellsAddress();
    this.rowArea = new Float64Array(buffer, area, cells);
    this.rowCover = new Float64Array(buffer, area + cells * DOUBLE_BYTES, cells);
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

function slice(values: Float64Array, first: number, end: number): Float64Array {
  return first === 0 && values.length === end ? values : values.subarray(first, end);
}

function grownCapacity(current: number, needed: number): number {
  if (needed <= current) return current;
  if (needed > DOUBLING_EDGE_LIMIT) return needed;
  let capacity = current;
  while (capacity < needed) capacity *= 2;
  return capacity;
}

const idle: RasterKernel[] = [];

export function acquireKernel(): RasterKernel {
  return idle.pop() ?? new RasterKernel();
}

export function releaseKernel(kernel: RasterKernel): void {
  kernel.meter.charge = undefined;
  if (kernel.byteLength > RETAINED_KERNEL_BYTES || idle.length >= MAX_IDLE_KERNELS) return;
  idle.push(kernel);
}
