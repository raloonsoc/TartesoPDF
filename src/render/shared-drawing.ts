import { availableParallelism, totalmem } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { PageLimits } from '../cos/budget.ts';
import type { DocumentLimits } from '../cos/document.ts';
import {
  ABORT_SLOT,
  FAILED_SLOT,
  FINISHED_SLOT,
  HEARTBEAT_SLOT,
  isPageReport,
  PARTIAL_SLOT,
  type PageJob,
  type PageReport,
  REPORT_BYTES,
  REPORT_HEADER_BYTES,
  STARTED_SLOT,
  STATUS_BYTES,
} from './page-job.ts';
import { planWorkers, residentCeiling } from './worker-plan.ts';

const START_AFTER_MILLISECONDS = 3000;
const WORKER_START_TIMEOUT_MILLISECONDS = 1000;
const WORKER_STALL_TIMEOUT_MILLISECONDS = 5000;
const DELIVERY_MARGIN_MILLISECONDS = 500;
const WORKER_SHUTDOWN_TIMEOUT_MILLISECONDS = 200;
const WAIT_SLICE_MILLISECONDS = 50;
const MAX_SHARED_DOCUMENT_BYTES = 256 * 1024 * 1024;
const MAX_REDECODED_BYTES = 32 * 1024 * 1024;
const CHANNELS = 4;
const COMPILED_ROOTS = ['/$bunfs/', '/~BUN/'];
const COMPILED_WORKER = './render/page-worker.ts';

export type ParallelOptions = {
  readonly startAfterMilliseconds?: number;
  readonly maxWorkers?: number;
  readonly maxResidentBytes?: number;
  readonly workerSpecifier?: string;
  readonly startTimeoutMilliseconds?: number;
  readonly stallTimeoutMilliseconds?: number;
  readonly shutdownTimeoutMilliseconds?: number;
};

export type SharedPage = {
  readonly bytes: Uint8Array;
  readonly pageIndex: number;
  readonly longSidePixels: number;
  readonly width: number;
  readonly height: number;
  readonly documentLimits: DocumentLimits;
  readonly pageLimits: PageLimits;
  readonly remainingMilliseconds: () => number;
  readonly redecodedBytes: () => number;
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

type Team = {
  readonly workers: readonly Worker[];
  readonly status: Int32Array;
  readonly pixels: SharedArrayBuffer;
  readonly report: SharedArrayBuffer;
};

export function shareDrawing(page: SharedPage, options: ParallelOptions): SharedDrawing {
  const startAt = performance.now() + (options.startAfterMilliseconds ?? START_AFTER_MILLISECONDS);
  let attempted = false;
  let drawn: SharedResult | undefined;

  return {
    takeOver() {
      if (drawn !== undefined) return true;
      if (attempted || performance.now() < startAt) return false;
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
  if (remaining < 2 * DELIVERY_MARGIN_MILLISECONDS) return undefined;
  if (page.redecodedBytes() > MAX_REDECODED_BYTES) return undefined;
  const count = workerCount(page, options, maxResidentBytes);
  if (count === 0) return undefined;
  const team = startTeam(page, options, count, remaining - DELIVERY_MARGIN_MILLISECONDS);
  if (team === undefined) return undefined;
  try {
    return waitForTeam(team, options, maxResidentBytes, performance.now() + remaining)
      ? collect(team)
      : undefined;
  } finally {
    stopTeam(team.workers, team.status, options);
  }
}

function stopTeam(workers: readonly Worker[], status: Int32Array, options: ParallelOptions): void {
  Atomics.store(status, ABORT_SLOT, 1);
  const timeout = options.shutdownTimeoutMilliseconds ?? WORKER_SHUTDOWN_TIMEOUT_MILLISECONDS;
  const deadline = performance.now() + timeout;
  for (;;) {
    const finished = Atomics.load(status, FINISHED_SLOT);
    const left = deadline - performance.now();
    if (finished >= Atomics.load(status, STARTED_SLOT) || left <= 0) break;
    Atomics.wait(status, FINISHED_SLOT, finished, left);
  }
  for (const worker of workers) void worker.terminate();
}

function waitForTeam(
  { workers, status }: Team,
  options: ParallelOptions,
  maxResidentBytes: number,
  deadline: number,
): boolean {
  const startTimeout = options.startTimeoutMilliseconds ?? WORKER_START_TIMEOUT_MILLISECONDS;
  const stallTimeout = options.stallTimeoutMilliseconds ?? WORKER_STALL_TIMEOUT_MILLISECONDS;
  const begun = performance.now();
  let beats = 0;
  let lastBeat = begun;
  for (;;) {
    if (Atomics.load(status, FAILED_SLOT) !== 0) return false;
    const finished = Atomics.load(status, FINISHED_SLOT);
    if (finished === workers.length) return true;
    const now = performance.now();
    const latest = Atomics.load(status, HEARTBEAT_SLOT) + finished;
    if (latest !== beats) {
      beats = latest;
      lastBeat = now;
    }
    const started = Atomics.load(status, STARTED_SLOT) === workers.length;
    if (!started && now - begun > startTimeout) return false;
    if (started && now - lastBeat > stallTimeout) return false;
    if (now >= deadline || process.memoryUsage.rss() > maxResidentBytes) return false;
    Atomics.wait(
      status,
      FINISHED_SLOT,
      finished,
      Math.min(deadline - now, WAIT_SLICE_MILLISECONDS),
    );
  }
}

function collect(team: Team): SharedResult | undefined {
  const report = readReport(team.report);
  if (report === undefined) return undefined;
  return {
    ...report,
    pixels: new Uint8ClampedArray(team.pixels).slice(),
    workers: team.workers.length,
    partial: Atomics.load(team.status, PARTIAL_SLOT) !== 0,
  };
}

function workerCount(page: SharedPage, options: ParallelOptions, maxResidentBytes: number): number {
  if (page.bytes.length > MAX_SHARED_DOCUMENT_BYTES) return 0;
  return planWorkers({
    cores: availableParallelism(),
    residentBytes: process.memoryUsage.rss(),
    ceilingBytes: maxResidentBytes,
    surfaceBytes: page.width * page.height * CHANNELS,
    wanted: options.maxWorkers,
  });
}

function startTeam(
  page: SharedPage,
  options: ParallelOptions,
  count: number,
  maxMilliseconds: number,
): Team | undefined {
  const bytes = new Uint8Array(new SharedArrayBuffer(page.bytes.length));
  bytes.set(page.bytes);
  const status = new SharedArrayBuffer(STATUS_BYTES);
  const pixels = new SharedArrayBuffer(page.width * page.height * CHANNELS);
  const report = new SharedArrayBuffer(REPORT_BYTES);
  const specifier = options.workerSpecifier ?? workerSpecifier();
  const workers: Worker[] = [];
  for (let index = 0; index < count; index++) {
    const job: PageJob = {
      bytes,
      pageIndex: page.pageIndex,
      longSidePixels: page.longSidePixels,
      documentLimits: page.documentLimits,
      pageLimits: { ...page.pageLimits, maxMilliseconds },
      stripeIndex: index,
      stripeCount: count,
      status,
      pixels,
      report,
    };
    const worker = startWorker(specifier, job);
    if (worker === undefined) {
      stopTeam(workers, new Int32Array(status), options);
      return undefined;
    }
    workers.push(worker);
  }
  return { workers, status: new Int32Array(status), pixels, report };
}

function startWorker(specifier: string, job: PageJob): Worker | undefined {
  const status = new Int32Array(job.status);
  const fail = () => {
    Atomics.store(status, FAILED_SLOT, 1);
  };
  try {
    const target = specifier.startsWith('file:') ? new URL(specifier) : specifier;
    const worker = new Worker(target, { workerData: job });
    worker.on('error', fail);
    worker.unref();
    return worker;
  } catch {
    fail();
    return undefined;
  }
}

function workerSpecifier(): string {
  const compiled = COMPILED_ROOTS.some((root) => import.meta.url.includes(root));
  return compiled ? COMPILED_WORKER : new URL('./page-worker.ts', import.meta.url).href;
}

function readReport(shared: SharedArrayBuffer): PageReport | undefined {
  const length = new Int32Array(shared, 0, 1)[0] ?? 0;
  if (length <= 0 || length > shared.byteLength - REPORT_HEADER_BYTES) return undefined;
  const text = new TextDecoder().decode(
    new Uint8Array(shared, REPORT_HEADER_BYTES, length).slice(),
  );
  const report: unknown = JSON.parse(text);
  return isPageReport(report) ? report : undefined;
}
