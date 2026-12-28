import { brIf, call, i32, localAt, loop } from '../wasm/instructions.ts';
import { assembleModule } from '../wasm/module.ts';
import { emitFunctions } from './calculator-emit.ts';
import { IMPORTS } from './calculator-instructions.ts';
import { layoutProgram } from './calculator-layout.ts';
import { lowerCalculatorProgram } from './calculator-lowering.ts';
import { DEGREES_PER_RADIAN, FULL_TURN } from './calculator-machine.ts';
import type { CalculatorProgram } from './calculator-program.ts';
import { VALUE_BYTES } from './calculator-writer.ts';

const PAGE_BYTES = 65_536;
const MAX_BATCH = 256;
const OPERATIONS_PER_BATCH = 1 << 21;
const EVALUATION_WORK = 16;
const OPERATIONS_PER_WORK_UNIT = 32;

export type CalculatorKernel = {
  readonly module: WebAssembly.Module;
  readonly inputCount: number;
  readonly outputCount: number;
  readonly batch: number;
  readonly work: number;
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
  const inputCount = domain.length / 2;
  const lowered = lowerCalculatorProgram(program, domain, outputCount, checkDeadline);
  const layout = layoutProgram(lowered, checkDeadline);
  const operations = Math.max(layout.liveCount, 1);
  const batch = Math.max(1, Math.min(MAX_BATCH, Math.floor(OPERATIONS_PER_BATCH / operations)));
  const stride = (inputCount + outputCount) * VALUE_BYTES;
  const slotBase = batch * stride;
  const pages = Math.ceil((slotBase + layout.slotCount * VALUE_BYTES) / PAGE_BYTES);
  const addresses = { inputCount, slotBase };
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
      end.set(i32.mul(count.get, i32.const(stride))),
      loop((again) => [
        call('f0', [record.get]),
        record.set(i32.add(record.get, i32.const(stride))),
        brIf(again, i32.ltS(record.get, end.get)),
      ]),
    ],
  } as const;
  const bytes = assembleModule({
    imports: IMPORTS,
    memory: { minimumPages: pages, maximumPages: pages },
    functions: [...chunks, run],
  });
  checkDeadline();
  const module = new WebAssembly.Module(bytes);
  checkDeadline();
  return {
    module,
    inputCount,
    outputCount,
    batch,
    work: EVALUATION_WORK + Math.floor(operations / OPERATIONS_PER_WORK_UNIT),
  };
}

export function instantiateCalculatorKernel(kernel: CalculatorKernel): CalculatorInstance {
  const instance = new WebAssembly.Instance(kernel.module, {
    env: {
      sin: (value: number) => Math.sin(value / DEGREES_PER_RADIAN),
      cos: (value: number) => Math.cos(value / DEGREES_PER_RADIAN),
      ln: (value: number) => Math.log(value),
      log: (value: number) => Math.log10(value),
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
  return {
    records: new Float64Array(memory.buffer),
    run: (count) => run(count),
  };
}
