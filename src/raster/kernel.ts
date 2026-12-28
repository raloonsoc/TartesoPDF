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
import type { Stripes } from './surface.ts';

export type WorkCharge = (units: number) => void;

const RETAINED_KERNEL_BYTES = 64 * 1024 * 1024;
const MAX_IDLE_KERNELS = 4;
const HEADER_BYTES = 8;
const ALIGNMENT = 8;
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
  readonly configure: (...offsets: number[]) => void;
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
  readonly countVisibleEdges: (
    count: number,
    width: number,
    height: number,
    rowStart: number,
    rowEnd: number,
  ) => number;
};

function checkedExports(exports: object): Exports {
  const { memory, configure, begin, nextRow, countVisibleEdges } = exports as Partial<
    Record<keyof Exports, unknown>
  >;
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof configure !== 'function' ||
    typeof begin !== 'function' ||
    typeof nextRow !== 'function' ||
    typeof countVisibleEdges !== 'function'
  ) {
    throw new RasterError('El módulo de rasterizado no exporta lo que se esperaba');
  }
  return { memory, configure, begin, nextRow, countVisibleEdges } as Exports;
}

function arrayBytes(capacity: Capacity): Readonly<Record<ArrayName, number>> {
  const { edges, active, width, height } = capacity;
  const doubles = edges * 8;
  const integers = edges * 4;
  const activeDoubles = active * 8;
  const activeIntegers = active * 4;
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
    activeEdges: activeIntegers,
    rowEdges: activeIntegers,
    sweepActive: activeIntegers,
    bandEdges: activeIntegers,
    keys: activeDoubles,
    xTop: activeDoubles,
    xBottom: activeDoubles,
    eventY: activeDoubles * 2,
    eventEdge: activeIntegers * 2,
    eventKind: activeIntegers * 2,
  };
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
  private header = new Int32Array(0);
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
      visible += this.exports.countVisibleEdges(end - first, width, height, rowStart, rowEnd);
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
    if (missing > 0) {
      allocating('ampliar la memoria del rasterizador', () => linear.grow(missing));
    }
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
