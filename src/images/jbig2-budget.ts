import type { CodingLines } from './ccitt-rows.ts';
import type { ChargeWork } from './charge-work.ts';
import { ImageError } from './image-error.ts';
import { MAX_JBIG2_RETAINED_BYTES, MAX_JBIG2_WORK } from './image-limits.ts';

export type Budget = {
  work: number;
  retained: number;
  mmrLines: CodingLines | undefined;
  readonly chargeWork: ChargeWork | undefined;
};

export const RETAINED_RESULT_BYTES = 128;
export const LIST_ENTRY_BYTES = 8;
export const HUFFMAN_LINE_BYTES = 96;
export const HUFFMAN_LINE_WORK = 16;

const BITMAP_OVERHEAD_BYTES = 192;

export function createBudget(chargeWork?: ChargeWork): Budget {
  return {
    work: MAX_JBIG2_WORK,
    retained: MAX_JBIG2_RETAINED_BYTES,
    mmrLines: undefined,
    chargeWork,
  };
}

export function reserveWork(budget: Budget, amount: number): void {
  budget.work -= amount;
  if (!(budget.work >= 0)) throw new ImageError('JBIG2: se agotó el presupuesto de trabajo');
}

export function spendWork(budget: Budget, amount: number): void {
  reserveWork(budget, amount);
  budget.chargeWork?.(amount);
}

export function spendRows(budget: Budget, rows: number, rowCost: number): void {
  reserveWork(budget, rows * rowCost);
  for (let row = 0; row < rows; row++) budget.chargeWork?.(rowCost);
}

export function requireMemory(budget: Budget, bytes: number): void {
  if (!(bytes <= budget.retained)) {
    throw new ImageError('JBIG2: se agotó el presupuesto de memoria');
  }
}

export function spendMemory(budget: Budget, bytes: number): void {
  requireMemory(budget, bytes);
  budget.retained -= bytes;
}

export function bitmapBytes(width: number, height: number): number {
  return Math.ceil(width / 8) * height + BITMAP_OVERHEAD_BYTES;
}
