import type { CosDocument } from '../cos/document.ts';
import type { PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { WasmError } from '../wasm/wasm-error.ts';
import { UncompilableError } from './calculator-graph.ts';
import {
  type CalculatorInstance,
  type CalculatorKernel,
  compileCalculatorKernel,
  instantiateCalculatorKernel,
} from './calculator-kernel.ts';
import { compiledKernels, keepKernel } from './calculator-kernel-cache.ts';
import { Machine, Tag } from './calculator-machine.ts';
import {
  MAX_CALCULATOR_BYTES,
  parseCalculatorProgram,
  type CalculatorProgram,
} from './calculator-program.ts';
import {
  chargeBudget,
  type CompileBudget,
  clamp,
  clampRange,
  MAX_FUNCTION_INPUTS,
  MAX_FUNCTION_OUTPUTS,
  readDomain,
  readRequiredRange,
} from './function-values.ts';
import type { CompiledFunction } from './pdf-function.ts';

const STEPS_PER_CHARGE = 1 << 12;
const STEP_WORK = 16;
const COMPILATION_WORK = 16;
const WORK_PER_DEADLINE_CHECK = 1 << 12;
export const COMPILATION_THRESHOLD = 1 << 17;

type Shape = {
  readonly domain: Float64Array;
  readonly range: Float64Array;
  readonly inputCount: number;
  readonly outputCount: number;
};

type Evaluator = (inputs: Float64Array, outputs: Float64Array, count: number) => void;

export function compileCalculatorFunction(
  document: CosDocument,
  stream: PdfStream,
  budget: CompileBudget,
): CompiledFunction {
  const dictionary = stream.dictionary;
  const domain = readDomain(document, dictionary, MAX_FUNCTION_INPUTS, 'función de tipo 4');
  const range = readRequiredRange(document, dictionary, 'función de tipo 4');
  const inputCount = domain.length / 2;
  const outputCount = range.length / 2;
  if (outputCount > MAX_FUNCTION_OUTPUTS) {
    throw new PdfError(`La función de tipo 4 supera los ${MAX_FUNCTION_OUTPUTS} resultados`);
  }
  const source = document.readStream(stream, MAX_CALCULATOR_BYTES);
  chargeBudget(budget, 'bytes', source.length);
  const program = parseAsFunctionWork(document, source);
  chargeBudget(budget, 'instructions', program.length);
  const shape: Shape = { domain, range, inputCount, outputCount };
  const interpret = interpreter(document, program, shape);
  let compiled: Evaluator | undefined;
  let refused = false;
  let evaluations = 0;
  const evaluator = (count: number): Evaluator => {
    if (compiled !== undefined) return compiled;
    if (refused) return interpret;
    evaluations += count;
    if (evaluations * program.length < COMPILATION_THRESHOLD) return interpret;
    document.chargeWork(program.length * COMPILATION_WORK);
    const kernel = compileOnce(document, stream.dataStart, program, shape);
    if (kernel === undefined) {
      refused = true;
      return interpret;
    }
    keepKernel(document, stream.dataStart, program.length, kernel);
    compiled = executor(document, instantiateCalculatorKernel(kernel), kernel, shape);
    document.checkDeadline();
    return compiled;
  };
  const single = new Float64Array(outputCount);
  return {
    inputCount,
    outputCount,
    evaluate(inputs, outputs, outputOffset) {
      evaluator(1)(inputs, single, 1);
      outputs.set(single, outputOffset);
    },
    evaluateBatch(inputs, outputs, count) {
      evaluator(count)(inputs, outputs, count);
    },
  };
}

function parseAsFunctionWork(document: CosDocument, source: Uint8Array): CalculatorProgram {
  document.beginFunctionWork();
  try {
    return parseCalculatorProgram(source);
  } finally {
    document.endFunctionWork();
  }
}

function compileOnce(
  document: CosDocument,
  key: number,
  program: CalculatorProgram,
  shape: Shape,
): CalculatorKernel | undefined {
  document.beginCompilation();
  try {
    return (
      compiledKernels(document).get(key) ??
      tryCompile(program, shape, () => document.checkDeadline())
    );
  } finally {
    document.endCompilation();
  }
}

function tryCompile(
  program: CalculatorProgram,
  shape: Shape,
  checkDeadline: () => void,
): CalculatorKernel | undefined {
  try {
    return compileCalculatorKernel(program, shape.domain, shape.outputCount, checkDeadline);
  } catch (error) {
    if (isRefusal(error)) return undefined;
    throw error;
  }
}

function isRefusal(error: unknown): boolean {
  return (
    error instanceof UncompilableError ||
    error instanceof WasmError ||
    error instanceof WebAssembly.CompileError ||
    error instanceof RangeError
  );
}

function executor(
  document: CosDocument,
  instance: CalculatorInstance,
  kernel: CalculatorKernel,
  shape: Shape,
): Evaluator {
  const { domain, range, inputCount, outputCount } = shape;
  const stride = inputCount + outputCount;
  const records = instance.records;
  let unwatchedWork = 0;
  return (inputs, outputs, count) => {
    for (let start = 0; start < count; start += kernel.batch) {
      const size = Math.min(kernel.batch, count - start);
      document.chargeWork(size * kernel.work);
      unwatchedWork += size * kernel.work;
      const watched = unwatchedWork >= WORK_PER_DEADLINE_CHECK;
      if (watched) document.checkDeadline();
      for (let item = 0; item < size; item++) {
        for (let index = 0; index < inputCount; index++) {
          records[item * stride + index] = clamp(
            inputs[(start + item) * inputCount + index] ?? 0,
            domain[2 * index] ?? 0,
            domain[2 * index + 1] ?? 0,
          );
        }
      }
      if (watched) runAsFunctionWork(document, instance, size);
      else instance.run(size);
      if (watched) {
        unwatchedWork = 0;
        document.checkDeadline();
      }
      for (let item = 0; item < size; item++) {
        const offset = (start + item) * outputCount;
        for (let index = 0; index < outputCount; index++) {
          outputs[offset + index] = records[item * stride + inputCount + index] ?? 0;
        }
        clampRange(outputs, offset, outputCount, range);
      }
    }
  };
}

function runAsFunctionWork(
  document: CosDocument,
  instance: CalculatorInstance,
  size: number,
): void {
  document.beginFunctionWork();
  try {
    instance.run(size);
  } finally {
    document.endFunctionWork();
  }
}

function interpreter(document: CosDocument, program: CalculatorProgram, shape: Shape): Evaluator {
  const { domain, range, inputCount, outputCount } = shape;
  const machine = new Machine();
  let pendingSteps = 0;
  return (inputs, outputs, count) => {
    for (let item = 0; item < count; item++) {
      machine.reset();
      for (let index = 0; index < inputCount; index++) {
        const low = domain[2 * index] ?? 0;
        const high = domain[2 * index + 1] ?? 0;
        machine.push(clamp(inputs[item * inputCount + index] ?? 0, low, high), Tag.real);
      }
      try {
        machine.run(program);
      } finally {
        pendingSteps += machine.executedSteps;
        if (pendingSteps >= STEPS_PER_CHARGE) {
          document.chargeWork(pendingSteps * STEP_WORK);
          pendingSteps = 0;
        }
      }
      const offset = item * outputCount;
      for (let index = outputCount - 1; index >= 0; index--) {
        outputs[offset + index] = machine.pop();
      }
      clampRange(outputs, offset, outputCount, range);
    }
  };
}
