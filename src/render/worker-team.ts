import { Worker } from 'node:worker_threads';
import {
  ABORT_SLOT,
  beatSlot,
  DRAWING_STATE,
  DRAWN_STATE,
  EVENTS_SLOT,
  FAILED_STATE,
  isPageReport,
  markState,
  PARTIAL_SLOT,
  PENDING_STATE,
  type PageJob,
  type PageReport,
  REPORT_BYTES,
  REPORT_HEADER_BYTES,
  sharedNow,
  stateSlot,
  statusBytes,
} from './page-job.ts';
import type { SharedPage, SharedResult } from './shared-drawing.ts';

const START_TIMEOUT_MILLISECONDS = 1000;
const STALL_TIMEOUT_MILLISECONDS = 5000;
const SHUTDOWN_TIMEOUT_MILLISECONDS = 200;
const WAIT_SLICE_MILLISECONDS = 50;
const CHANNELS = 4;
const COMPILED_ROOTS = ['/$bunfs/', '/~BUN/'];
const COMPILED_WORKER = './render/page-worker.ts';

export type TeamOptions = {
  readonly maxResidentBytes?: number;
  readonly workerSpecifier?: string;
  readonly startTimeoutMilliseconds?: number;
  readonly stallTimeoutMilliseconds?: number;
  readonly shutdownTimeoutMilliseconds?: number;
};

export type TeamPlan = {
  readonly count: number;
  readonly deadline: number;
  readonly deliveryMargin: number;
  readonly maxResidentBytes: number;
};

type Team = {
  readonly workers: readonly Worker[];
  readonly status: Int32Array;
  readonly sharedPixels: SharedArrayBuffer;
  readonly report: SharedArrayBuffer;
};

export function drawWithTeam(
  page: SharedPage,
  plan: TeamPlan,
  options: TeamOptions,
): SharedResult | undefined {
  const team = startTeam(page, plan, options);
  if (team === undefined) return undefined;
  try {
    return waitForTeam(team, plan, options) ? collect(team) : undefined;
  } finally {
    stopTeam(team.workers, team.status, options);
  }
}

function waitForTeam(
  { workers, status }: Team,
  { deadline, maxResidentBytes }: TeamPlan,
  options: TeamOptions,
): boolean {
  const startTimeout = options.startTimeoutMilliseconds ?? START_TIMEOUT_MILLISECONDS;
  const stallTimeout = options.stallTimeoutMilliseconds ?? STALL_TIMEOUT_MILLISECONDS;
  const begun = performance.now();
  const beats = new Int32Array(workers.length).fill(-1);
  const beatTimes = new Float64Array(workers.length);
  for (;;) {
    const events = Atomics.load(status, EVENTS_SLOT);
    const now = performance.now();
    let drawn = 0;
    for (let index = 0; index < workers.length; index++) {
      const state = Atomics.load(status, stateSlot(index));
      if (state === FAILED_STATE) return false;
      if (state === PENDING_STATE && now - begun > startTimeout) return false;
      if (state === DRAWN_STATE) drawn++;
      if (state !== DRAWING_STATE) continue;
      const beat = Atomics.load(status, beatSlot(index));
      if (beat !== beats[index]) {
        beats[index] = beat;
        beatTimes[index] = now;
      } else if (now - (beatTimes[index] ?? now) > stallTimeout) {
        return false;
      }
    }
    const left = deadline - sharedNow();
    if (drawn === workers.length) return left >= 0;
    if (left <= 0 || process.memoryUsage.rss() > maxResidentBytes) return false;
    Atomics.wait(status, EVENTS_SLOT, events, Math.min(left, WAIT_SLICE_MILLISECONDS));
  }
}

function stopTeam(workers: readonly Worker[], status: Int32Array, options: TeamOptions): void {
  Atomics.store(status, ABORT_SLOT, 1);
  const timeout = options.shutdownTimeoutMilliseconds ?? SHUTDOWN_TIMEOUT_MILLISECONDS;
  const deadline = performance.now() + timeout;
  for (;;) {
    const events = Atomics.load(status, EVENTS_SLOT);
    const drawing = workers.some(
      (_worker, index) => Atomics.load(status, stateSlot(index)) === DRAWING_STATE,
    );
    const left = deadline - performance.now();
    if (!drawing || left <= 0) break;
    Atomics.wait(status, EVENTS_SLOT, events, left);
  }
  for (const worker of workers) void worker.terminate();
}

function collect(team: Team): SharedResult | undefined {
  const report = readReport(team.report);
  if (report === undefined) return undefined;
  return {
    ...report,
    pixels: new Uint8ClampedArray(team.sharedPixels).slice(),
    workers: team.workers.length,
    partial: Atomics.load(team.status, PARTIAL_SLOT) !== 0,
  };
}

function startTeam(page: SharedPage, plan: TeamPlan, options: TeamOptions): Team | undefined {
  const { count } = plan;
  const bytes = new Uint8Array(new SharedArrayBuffer(page.file.length));
  bytes.set(page.file.all());
  const status = new SharedArrayBuffer(statusBytes(count));
  const sharedPixels = new SharedArrayBuffer(page.width * page.height * CHANNELS);
  const report = new SharedArrayBuffer(REPORT_BYTES);
  const specifier = options.workerSpecifier ?? workerSpecifier();
  const workers: Worker[] = [];
  for (let index = 0; index < count; index++) {
    const job: PageJob = {
      bytes,
      pageIndex: page.pageIndex,
      longSidePixels: page.longSidePixels,
      documentLimits: page.documentLimits,
      pageLimits: page.pageLimits,
      cachedFonts: page.cachedFonts,
      kernels: page.kernels(),
      deadline: plan.deadline - plan.deliveryMargin,
      stripeIndex: index,
      stripeCount: count,
      status,
      sharedPixels,
      report,
    };
    const worker = startWorker(specifier, job);
    if (worker === undefined) {
      stopTeam(workers, new Int32Array(status), options);
      return undefined;
    }
    workers.push(worker);
  }
  return { workers, status: new Int32Array(status), sharedPixels, report };
}

function startWorker(specifier: string, job: PageJob): Worker | undefined {
  const status = new Int32Array(job.status);
  const fail = () => markState(status, job.stripeIndex, FAILED_STATE);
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
  const report = parseReport(text);
  return isPageReport(report) ? report : undefined;
}

function parseReport(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}
