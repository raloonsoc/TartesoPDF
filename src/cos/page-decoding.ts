import type { PageBudget } from './budget.ts';
import { PdfStreamLimitError } from './pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES } from './stream-data.ts';

export function chargeDecodedStage(budget: PageBudget | undefined, bytes: number): number {
  if (budget === undefined) return MAX_DECODED_STREAM_BYTES;
  budget.chargeDecodedBytes(bytes);
  return budget.remainingDecodedBytes;
}

export function paceForPage(budget: PageBudget | undefined, units: number): void {
  budget?.chargeWork(units);
  budget?.checkDeadline();
}

export function decodeForPage<T>(
  budget: PageBudget | undefined,
  maxBytes: number,
  decode: (limit: number) => T,
): T {
  if (budget === undefined) return decode(maxBytes);
  budget.checkDeadline();
  const limit = Math.min(maxBytes, budget.remainingDecodedBytes);
  try {
    return decode(limit);
  } catch (error) {
    if (!(error instanceof PdfStreamLimitError)) throw error;
    if (budget.remainingDecodedBytes < maxBytes) budget.exhaust('decoded-bytes');
    budget.chargeDecodedBytes(limit);
    throw error;
  }
}
