import type { CosDocument } from '../cos/document.ts';
import type { CalculatorKernel } from './calculator-kernel.ts';

const MIN_KEPT_INSTRUCTIONS = 1 << 12;
const MAX_KEPT_KERNELS = 8;

export type CompiledKernels = ReadonlyMap<number, CalculatorKernel>;

const stores = new WeakMap<CosDocument, Map<number, CalculatorKernel>>();

function storeOf(document: CosDocument): Map<number, CalculatorKernel> {
  let store = stores.get(document);
  if (store === undefined) {
    store = new Map();
    stores.set(document, store);
  }
  return store;
}

export function compiledKernels(document: CosDocument): CompiledKernels {
  return storeOf(document);
}

export function adoptKernels(document: CosDocument, kernels: CompiledKernels): void {
  for (const [key, kernel] of kernels) storeOf(document).set(key, kernel);
}

export function keepKernel(
  document: CosDocument,
  key: number,
  instructions: number,
  kernel: CalculatorKernel,
): void {
  const store = storeOf(document);
  if (instructions >= MIN_KEPT_INSTRUCTIONS && store.size < MAX_KEPT_KERNELS) {
    store.set(key, kernel);
  }
}
