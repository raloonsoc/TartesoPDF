import { ImageError } from './image-error.ts';
import { MAX_JBIG2_RETAINED_PIXELS, MAX_JBIG2_WORK } from './image-limits.ts';

export type Budget = {
  work: number;
  retained: number;
};

export function createBudget(): Budget {
  return { work: MAX_JBIG2_WORK, retained: MAX_JBIG2_RETAINED_PIXELS };
}

export function spendWork(budget: Budget, amount: number): void {
  budget.work -= amount;
  if (!(budget.work >= 0)) throw new ImageError('JBIG2: se agotó el presupuesto de trabajo');
}

export function spendMemory(budget: Budget, pixels: number): void {
  budget.retained -= pixels;
  if (!(budget.retained >= 0)) throw new ImageError('JBIG2: se agotó el presupuesto de memoria');
}
