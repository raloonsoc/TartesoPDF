import { availableParallelism, totalmem } from 'node:os';
import type { CompiledKernels } from '../content/calculator-kernel-cache.ts';
import type { PageLimits } from '../cos/budget.ts';
import type { DocumentLimits } from '../cos/document.ts';
import type { FileBytes } from '../cos/file-bytes.ts';
import { type PageReport, sharedNow } from './page-job.ts';
import { planWorkers, residentCeiling } from './worker-plan.ts';
import { drawWithTeam, type TeamOptions } from './worker-team.ts';

const START_AFTER_MILLISECONDS = 3000;
const DELIVERY_MARGIN_MILLISECONDS = 500;
const MAX_SHARED_DOCUMENT_BYTES = 256 * 1024 * 1024;
const MAX_REDECODED_BYTES = 32 * 1024 * 1024;
const CHANNELS = 4;

export type ParallelOptions = TeamOptions & {
  readonly startAfterMilliseconds?: number;
  readonly maxWorkers?: number;
  readonly now?: () => number;
};

export type SharedPage = {
  readonly file: FileBytes;
  readonly pageIndex: number;
  readonly longSidePixels: number;
  readonly width: number;
  readonly height: number;
  readonly documentLimits: DocumentLimits;
  readonly cachedFonts: number;
  readonly pageLimits: PageLimits;
  readonly remainingMilliseconds: () => number;
  readonly redecodedBytes: () => number;
  readonly kernels: () => CompiledKernels;
};

export type SharedResult = PageReport & {
  readonly pixels: Uint8ClampedArray;
  readonly workers: number;
  readonly partial: boolean;
};

export type SharedDrawing = {
  takeOver(): boolean;
  result(): SharedResult | undefined;
  dispose(): void;
};

export function shareDrawing(page: SharedPage, options: ParallelOptions): SharedDrawing {
  const now = options.now ?? (() => performance.now());
  const startAt = now() + (options.startAfterMilliseconds ?? START_AFTER_MILLISECONDS);
  let attempted = false;
  let drawn: SharedResult | undefined;

  return {
    takeOver() {
      if (drawn !== undefined) return true;
      if (attempted || now() < startAt) return false;
      attempted = true;
      drawn = drawWithWorkers(page, options);
      return drawn !== undefined;
    },
    result: () => drawn,
    dispose() {
      attempted = true;
    },
  };
}

function drawWithWorkers(page: SharedPage, options: ParallelOptions): SharedResult | undefined {
  const maxResidentBytes = options.maxResidentBytes ?? residentCeiling(totalmem());
  const remaining = page.remainingMilliseconds();
  const deadline = sharedNow() + remaining;
  if (remaining < 2 * DELIVERY_MARGIN_MILLISECONDS) return undefined;
  if (page.redecodedBytes() > MAX_REDECODED_BYTES) return undefined;
  const count = workerCount(page, options, maxResidentBytes);
  if (count === 0) return undefined;
  return drawWithTeam(
    page,
    { count, deadline, deliveryMargin: DELIVERY_MARGIN_MILLISECONDS, maxResidentBytes },
    options,
  );
}

function workerCount(page: SharedPage, options: ParallelOptions, maxResidentBytes: number): number {
  if (page.file.length > MAX_SHARED_DOCUMENT_BYTES) return 0;
  return planWorkers({
    cores: availableParallelism(),
    residentBytes: process.memoryUsage.rss(),
    ceilingBytes: maxResidentBytes,
    surfaceBytes: page.width * page.height * CHANNELS,
    wanted: options.maxWorkers,
  });
}
