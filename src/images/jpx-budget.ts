import type { ChargeWork } from './charge-work.ts';
import { ImageError } from './image-error.ts';
import { MAX_JPX_RETAINED_BYTES, MAX_JPX_WORK } from './image-limits.ts';

export class JpxDataError extends ImageError {}

export class JpxMemoryError extends ImageError {}

export class JpxWorkError extends ImageError {}

export type JpxBudget = {
  retained: number;
  work: number;
  readonly chargeWork: ChargeWork | undefined;
};

export function createJpxBudget(chargeWork?: ChargeWork): JpxBudget {
  return { retained: MAX_JPX_RETAINED_BYTES, work: MAX_JPX_WORK, chargeWork };
}

export function spendWork(budget: JpxBudget, units: number): void {
  budget.work -= units;
  if (!(budget.work >= 0)) throw new JpxWorkError('JPX: se agotó el presupuesto de trabajo');
  budget.chargeWork?.(units);
}

export function spendMemory(budget: JpxBudget, bytes: number): void {
  if (!(bytes <= budget.retained)) {
    throw new JpxMemoryError('JPX: se agotó el presupuesto de memoria');
  }
  budget.retained -= bytes;
}

export function releaseMemory(budget: JpxBudget, bytes: number): void {
  budget.retained += bytes;
}
