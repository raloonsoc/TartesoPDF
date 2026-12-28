import type { DocumentLimits } from '../cos/document.ts';
import type { PageLimits } from '../cos/budget.ts';

export const FINISHED_SLOT = 0;
export const FAILED_SLOT = 1;
export const STARTED_SLOT = 2;
export const HEARTBEAT_SLOT = 3;
export const PARTIAL_SLOT = 4;
export const ABORT_SLOT = 5;
export const STATUS_BYTES = 6 * Int32Array.BYTES_PER_ELEMENT;
export const REPORT_BYTES = 64 * 1024;
export const REPORT_HEADER_BYTES = Int32Array.BYTES_PER_ELEMENT;

export type PageJob = {
  readonly bytes: Uint8Array;
  readonly pageIndex: number;
  readonly longSidePixels: number;
  readonly documentLimits: DocumentLimits;
  readonly pageLimits: PageLimits;
  readonly stripeIndex: number;
  readonly stripeCount: number;
  readonly status: SharedArrayBuffer;
  readonly pixels: SharedArrayBuffer;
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
    'status' in value &&
    value.status instanceof SharedArrayBuffer &&
    'pixels' in value &&
    value.pixels instanceof SharedArrayBuffer &&
    'report' in value &&
    value.report instanceof SharedArrayBuffer &&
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
