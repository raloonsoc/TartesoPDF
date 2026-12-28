import { brIf, call, i32, localAt, loop } from '../wasm/instructions.ts';
import { assembleModule } from '../wasm/module.ts';
import { WasmError } from '../wasm/wasm-error.ts';
import { emitFunctions } from './calculator-emit.ts';
import { IMPORTS } from './calculator-instructions.ts';
import { layoutProgram } from './calculator-layout.ts';
import { type LoweredProgram, lowerCalculatorProgram } from './calculator-lowering.ts';
import { type Memo, memoFunctions, planMemo, seedMemo } from './calculator-memo.ts';
import { DEGREES_PER_RADIAN, FULL_TURN } from './calculator-machine.ts';
import type { CalculatorProgram } from './calculator-program.ts';
import { VALUE_BYTES } from './calculator-writer.ts';

const PAGE_BYTES = 65_536;
const MAX_BATCH = 256;
const OPERATIONS_PER_BATCH = 1 << 21;
const EVALUATION_WORK = 16;
const OPERATIONS_PER_WORK_UNIT = 32;
const INTERLEAVED_LANES = 4;
const MIN_INTERLEAVED_OPERATIONS = 1 << 12;
const MAX_INTERLEAVED_OPERATIONS = 1 << 19;

export type CalculatorKernel = {
  readonly module: WebAssembly.Module;
  readonly inputCount: number;
  readonly outputCount: number;
  readonly batch: number;
  readonly lanes: number;
  readonly work: number;
  readonly memo: Memo;
};

type Shape = {
  readonly inputCount: number;
  readonly outputCount: number;
};

export type CalculatorInstance = {
  readonly records: Float64Array;
  readonly run: (count: number) => void;
};

export function compileCalculatorKernel(
  program: CalculatorProgram,
  domain: Float64Array,
  outputCount: number,
  checkDeadline: () => void,
): CalculatorKernel {
  const lowered = lowerCalculatorProgram(program, domain, outputCount, checkDeadline);
  const shape = { inputCount: domain.length / 2, outputCount };
  const size = lowered.graph.size;
  const interleaved =
    lowered.graph.branches.size === 0 &&
    size >= MIN_INTERLEAVED_OPERATIONS &&
    size <= MAX_INTERLEAVED_OPERATIONS;
  if (interleaved) {
    try {
      return generate(lowered, shape, INTERLEAVED_LANES, checkDeadline);
    } catch (error) {
      if (!(error instanceof WasmError)) throw error;
    }
  }
  return generate(lowered, shape, 1, checkDeadline);
}

function generate(
  lowered: LoweredProgram,
  { inputCount, outputCount }: Shape,
  lanes: number,
  checkDeadline: () => void,
): CalculatorKernel {
  const layout = layoutProgram(lowered, checkDeadline, lanes);
  const operations = Math.max(layout.liveCount, 1);
  const affordable = Math.floor(OPERATIONS_PER_BATCH / operations);
  const batch = lanes * Math.max(1, Math.floor(Math.min(MAX_BATCH, affordable) / lanes));
  const recordStride = (inputCount + outputCount) * VALUE_BYTES;
  const slotBase = batch * recordStride;
  const slotStride = layout.slotCount * VALUE_BYTES;
  const memo = planMemo(lowered.graph.operations, slotBase + lanes * slotStride);
  const pages = Math.ceil(memo.end / PAGE_BYTES);
  const memoized = memo.tables.map((table) => table.name);
  const addresses = { inputCount, slotBase, memoized, lanes, recordStride, slotStride };
  const chunks = emitFunctions(lowered.graph, layout, addresses, lowered.outputs, checkDeadline);
  const count = localAt(0);
  const record = localAt(1);
  const end = localAt(2);
  const run = {
    name: 'run',
    params: ['i32'],
    results: [],
    locals: ['i32', 'i32'],
    body: () => [
      end.set(i32.mul(count.get, i32.const(recordStride))),
      loop((again) => [
        call('f0', [record.get]),
        record.set(i32.add(record.get, i32.const(lanes * recordStride))),
        brIf(again, i32.ltS(record.get, end.get)),
      ]),
    ],
  } as const;
  const bytes = assembleModule({
    imports: IMPORTS,
    memory: { minimumPages: pages, maximumPages: pages },
    functions: [...chunks, ...memoFunctions(memo), run],
  });
  checkDeadline();
  const module = new WebAssembly.Module(bytes);
  checkDeadline();
  return {
    module,
    inputCount,
    outputCount,
    batch,
    lanes,
    work: EVALUATION_WORK + Math.floor(operations / OPERATIONS_PER_WORK_UNIT),
    memo,
  };
}

export function instantiateCalculatorKernel(kernel: CalculatorKernel): CalculatorInstance {
  const functions = {
    sin: (value: number) => Math.sin(value / DEGREES_PER_RADIAN),
    cos: (value: number) => Math.cos(value / DEGREES_PER_RADIAN),
    ln: (value: number) => Math.log(value),
    log: (value: number) => Math.log10(value),
  };
  const instance = new WebAssembly.Instance(kernel.module, {
    env: {
      ...functions,
      exp: (base: number, exponent: number) => base ** exponent,
      atan: (y: number, x: number) => {
        const degrees = Math.atan2(y, x) * DEGREES_PER_RADIAN;
        return degrees < 0 ? degrees + FULL_TURN : degrees;
      },
      toInt32: (value: number) => value | 0,
    },
  });
  const { memory, run } = instance.exports;
  if (!(memory instanceof WebAssembly.Memory) || typeof run !== 'function') {
    throw new TypeError('El módulo de la función PostScript no tiene las exportaciones esperadas');
  }
  const records = new Float64Array(memory.buffer);
  seedMemo(kernel.memo, records, functions);
  return { records, run: (count) => run(count) };
}
