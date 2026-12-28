import { ImageError } from './image-error.ts';
import { JpxDataError } from './jpx-budget.ts';
import { JPX_CODE } from './jpx-code.ts';
import type { CodeBlock } from './jpx-geometry.ts';

const PAGE_BYTES = 65536;
const INPUT_ADDRESS = 192 * 1024;
const INPUT_BYTES = 1024 * 1024;
const SAMPLES_ADDRESS = INPUT_ADDRESS + INPUT_BYTES;
const SAMPLE_BYTES = 4;
const RETAINED_MODULE_BYTES = 16 * 1024 * 1024;
export const MAX_STORED_SAMPLES = 1 << 16;

export type Samples = Int32Array | Float32Array;

export const LIFTS = { delta: 0, gamma: 1, beta: 2, alpha: 3, update: 4, predict: 5 } as const;

export type Lift = (typeof LIFTS)[keyof typeof LIFTS];

export type BlockPlacement = {
  readonly start: number;
  readonly step: number;
  readonly rowStep: number;
  readonly shift: number;
  readonly delta: number;
};

type Exports = {
  readonly memory: WebAssembly.Memory;
  readonly begin_block: (...values: number[]) => void;
  readonly decode_segment: (length: number, passes: number) => number;
  readonly place_block: (...values: number[]) => void;
  readonly spread_row: (from: number, to: number, width: number) => void;
  readonly synthesize_row: (...values: number[]) => void;
  readonly scale_row: (address: number, width: number, high: number) => void;
  readonly lift_row: (...values: number[]) => void;
  readonly transform_colors: (...values: number[]) => void;
  readonly store_samples: (...values: number[]) => void;
};

export type JpxModule = {
  reserve(length: number, reversible: boolean): Samples;
  decodeBlock(block: CodeBlock, orientation: number, style: number, planes: number): void;
  placeBlock(samples: Samples, placement: BlockPlacement): void;
  spreadRow(from: Samples, start: number, to: Samples, target: number, width: number): void;
  synthesizeRow(samples: Samples, start: number, width: number, parity: number): void;
  scaleRow(samples: Samples, start: number, width: number, high: boolean): void;
  liftRow(
    samples: Samples,
    target: number,
    above: number,
    below: number,
    width: number,
    lift: Lift,
  ): void;
  transformColors(first: Samples, second: Samples, third: Samples): void;
  storeSamples(
    samples: Samples,
    start: number,
    length: number,
    depth: number,
    output: Uint8Array | Uint16Array,
  ): void;
  release(): void;
};

let compiled: WebAssembly.Module | undefined;
let idle: Exports | undefined;

export function openJpxModule(sampleCount: number): JpxModule {
  const exports = idle ?? instantiate();
  idle = undefined;
  const { buffer } = grow(exports.memory, SAMPLES_ADDRESS + sampleCount * SAMPLE_BYTES);
  const input = new Uint8Array(buffer, INPUT_ADDRESS, INPUT_BYTES);
  const words = new Uint16Array(buffer, INPUT_ADDRESS, MAX_STORED_SAMPLES);
  let end = SAMPLES_ADDRESS;
  return {
    reserve(length, reversible) {
      const address = end;
      end += length * SAMPLE_BYTES;
      return reversible
        ? new Int32Array(buffer, address, length)
        : new Float32Array(buffer, address, length);
    },
    decodeBlock(block, orientation, style, planes) {
      const { x0, y0, x1, y1, passes, segments = [] } = block;
      exports.begin_block(x1 - x0, y1 - y0, orientation, style, planes, passes);
      for (const segment of segments) {
        const length = writeChunks(input, segment.chunks);
        if (exports.decode_segment(length, segment.passes) === 0) {
          throw new JpxDataError('JPX: bloque de código dañado');
        }
      }
    },
    placeBlock(samples, { start, step, rowStep, shift, delta }) {
      const { byteOffset, length } = samples;
      const reversible = reversibleCode(samples);
      exports.place_block(byteOffset, length, start, step, rowStep, shift, delta, reversible);
    },
    spreadRow(from, start, to, target, width) {
      exports.spread_row(addressOf(from, start), addressOf(to, target), width);
    },
    synthesizeRow(samples, start, width, parity) {
      exports.synthesize_row(addressOf(samples, start), width, parity, reversibleCode(samples));
    },
    scaleRow(samples, start, width, high) {
      exports.scale_row(addressOf(samples, start), width, high ? 1 : 0);
    },
    liftRow(samples, target, above, below, width, lift) {
      exports.lift_row(
        addressOf(samples, target),
        addressOf(samples, above),
        addressOf(samples, below),
        width,
        lift,
      );
    },
    transformColors(first, second, third) {
      exports.transform_colors(
        first.byteOffset,
        second.byteOffset,
        third.byteOffset,
        first.length,
        reversibleCode(first),
      );
    },
    storeSamples(samples, start, length, depth, output) {
      exports.store_samples(addressOf(samples, start), length, depth, reversibleCode(samples));
      const stored = output instanceof Uint16Array ? words : input;
      output.set(stored.subarray(0, length), start);
    },
    release() {
      if (buffer.byteLength <= RETAINED_MODULE_BYTES) idle = exports;
    },
  };
}

function addressOf(samples: Samples, index: number): number {
  return samples.byteOffset + index * SAMPLE_BYTES;
}

function reversibleCode(samples: Samples): number {
  return samples instanceof Int32Array ? 1 : 0;
}

function writeChunks(input: Uint8Array, chunks: readonly Uint8Array[]): number {
  let length = 0;
  for (const chunk of chunks) {
    const fitting = chunk.subarray(0, input.length - length);
    input.set(fitting, length);
    length += fitting.length;
  }
  return length;
}

function grow(memory: WebAssembly.Memory, bytes: number): WebAssembly.Memory {
  const missing = Math.ceil(bytes / PAGE_BYTES) - memory.buffer.byteLength / PAGE_BYTES;
  if (missing <= 0) return memory;
  try {
    memory.grow(missing);
  } catch (error) {
    throw new ImageError('JPX: no se pudo reservar la memoria de las muestras', { cause: error });
  }
  return memory;
}

function instantiate(): Exports {
  compiled ??= new WebAssembly.Module(Uint8Array.fromBase64(JPX_CODE));
  const { exports } = new WebAssembly.Instance(compiled);
  if (
    !(exports.memory instanceof WebAssembly.Memory) ||
    typeof exports.begin_block !== 'function'
  ) {
    throw new ImageError('El módulo de JPEG 2000 no exporta lo que se esperaba');
  }
  return exports as Exports;
}
