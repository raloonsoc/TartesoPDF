import { CALCULATOR_CODE } from './calculator-code.ts';
import { FULL_TURN } from './calculator-machine.ts';
import { Operation } from './calculator-operations.ts';
import { cosineOfDegrees, DEGREES_PER_RADIAN, sineOfDegrees } from './circular-functions.ts';

const PROGRAM_ADDRESS = 128 * 1024;
export const HEAP_ADDRESS = PROGRAM_ADDRESS + 1024 + 32 * 1024 + 16 * 1024;
const PAGE_BYTES = 65_536;

type Exports = {
  readonly memory: WebAssembly.Memory;
  readonly run: (count: number) => void;
  readonly reset: () => void;
};

type Evaluate = (operation: number, address: number, count: number) => void;

export type CalculatorMachine = {
  readonly memory: ArrayBufferLike;
  readonly header: Uint32Array;
  readonly run: (count: number) => void;
};

let compiled: WebAssembly.Module | undefined;

export function startCalculator(bytes: number): CalculatorMachine {
  compiled ??= new WebAssembly.Module(Uint8Array.fromBase64(CALCULATOR_CODE));
  let values = new Float64Array(0);
  const { memory, run, reset } = instantiate(compiled, (operation, address, count) => {
    evaluate(operation, values, address / Float64Array.BYTES_PER_ELEMENT, count);
  });
  const missing = Math.ceil(bytes / PAGE_BYTES) - memory.buffer.byteLength / PAGE_BYTES;
  if (missing > 0) memory.grow(missing);
  values = new Float64Array(memory.buffer);
  reset();
  return { memory: memory.buffer, header: new Uint32Array(memory.buffer, PROGRAM_ADDRESS), run };
}

function instantiate(module: WebAssembly.Module, evaluate: Evaluate): Exports {
  const { memory, run, reset } = new WebAssembly.Instance(module, { env: { evaluate } }).exports;
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof run !== 'function' ||
    typeof reset !== 'function'
  ) {
    throw new TypeError('El módulo de la calculadora no exporta lo que se esperaba');
  }
  return { memory, run, reset } as Exports;
}

function evaluate(operation: Operation, values: Float64Array, first: number, count: number): void {
  const end = first + count;
  switch (operation) {
    case Operation.sin:
      for (let at = first; at < end; at++) values[at] = sineOfDegrees(values[at] ?? 0);
      return;
    case Operation.cos:
      for (let at = first; at < end; at++) values[at] = cosineOfDegrees(values[at] ?? 0);
      return;
    case Operation.ln:
      for (let at = first; at < end; at++) values[at] = Math.log(values[at] ?? 0);
      return;
    case Operation.log:
      for (let at = first; at < end; at++) values[at] = Math.log10(values[at] ?? 0);
      return;
    case Operation.exp:
      for (let index = 0; index < count; index++) {
        const at = first + 2 * index;
        values[first + index] = (values[at] ?? 0) ** (values[at + 1] ?? 0);
      }
      return;
    case Operation.atan:
      for (let index = 0; index < count; index++) {
        const at = first + 2 * index;
        const degrees = Math.atan2(values[at] ?? 0, values[at + 1] ?? 0) * DEGREES_PER_RADIAN;
        values[first + index] = degrees < 0 ? degrees + FULL_TURN : degrees;
      }
      return;
    default:
      throw new RangeError(`Operación trascendente desconocida: ${operation}`);
  }
}
