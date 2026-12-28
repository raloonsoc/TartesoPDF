import type { CompiledKernels } from '../content/calculator-kernel-cache.ts';
import type { DocumentLimits } from '../cos/document.ts';
import type { PageLimits } from '../cos/budget.ts';

export const ABORT_SLOT = 0;
export const PARTIAL_SLOT = 1;
export const EVENTS_SLOT = 2;
const SHARED_SLOTS = 3;
const SLOTS_PER_WORKER = 2;

export const PENDING_STATE = 0;
export const DRAWING_STATE = 1;
export const DRAWN_STATE = 2;
export const FAILED_STATE = 3;

export function statusBytes(workers: number): number {
  return (SHARED_SLOTS + workers * SLOTS_PER_WORKER) * Int32Array.BYTES_PER_ELEMENT;
}

export function stateSlot(worker: number): number {
  return SHARED_SLOTS + worker * SLOTS_PER_WORKER;
}

export function beatSlot(worker: number): number {
  return stateSlot(worker) + 1;
}

export function markState(status: Int32Array, worker: number, state: number): void {
  Atomics.store(status, stateSlot(worker), state);
  Atomics.add(status, EVENTS_SLOT, 1);
  Atomics.notify(status, EVENTS_SLOT);
}

export function sharedNow(): number {
  return performance.timeOrigin + performance.now();
}

export const REPORT_BYTES = 64 * 1024;
export const REPORT_HEADER_BYTES = Int32Array.BYTES_PER_ELEMENT;

export type PageJob = {
  readonly bytes: Uint8Array;
  readonly pageIndex: number;
  readonly longSidePixels: number;
  readonly documentLimits: DocumentLimits;
  readonly pageLimits: PageLimits;
  readonly deadline: number;
  readonly cachedFonts: number;
  readonly kernels: CompiledKernels;
  readonly stripeIndex: number;
  readonly stripeCount: number;
  readonly status: SharedArrayBuffer;
  readonly sharedPixels: SharedArrayBuffer;
  readonly report: SharedArrayBuffer;
};

export type PageReport = {
  readonly problems: readonly string[];
  readonly problemCount: number;
};

export function isPageJob(value: unknown): value is PageJob {
  return (
    typeof value === 'object' &&
    value !== null &&
    'bytes' in value &&
    value.bytes instanceof Uint8Array &&
    'kernels' in value &&
    value.kernels instanceof Map &&
    'status' in value &&
    value.status instanceof SharedArrayBuffer &&
    'sharedPixels' in value &&
    value.sharedPixels instanceof SharedArrayBuffer &&
    'report' in value &&
    value.report instanceof SharedArrayBuffer &&
    'cachedFonts' in value &&
    typeof value.cachedFonts === 'number' &&
    'deadline' in value &&
    typeof value.deadline === 'number' &&
    'stripeIndex' in value &&
    typeof value.stripeIndex === 'number' &&
    'stripeCount' in value &&
    typeof value.stripeCount === 'number' &&
    'pageIndex' in value &&
    typeof value.pageIndex === 'number' &&
    'longSidePixels' in value &&
    typeof value.longSidePixels === 'number' &&
    'documentLimits' in value &&
    typeof value.documentLimits === 'object' &&
    'pageLimits' in value &&
    typeof value.pageLimits === 'object'
  );
}

export function isPageReport(value: unknown): value is PageReport {
  return (
    typeof value === 'object' &&
    value !== null &&
    'problems' in value &&
    Array.isArray(value.problems) &&
    value.problems.every((problem) => typeof problem === 'string') &&
    'problemCount' in value &&
    typeof value.problemCount === 'number'
  );
}
