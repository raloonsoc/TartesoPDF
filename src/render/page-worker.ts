import { workerData } from 'node:worker_threads';
import { createFontCache } from '../content/font-cache.ts';
import { PageBudget } from '../cos/budget.ts';
import { paintsRow, type Surface } from '../raster/surface.ts';
import { readDocument } from './open-document.ts';
import {
  ABORT_SLOT,
  FAILED_SLOT,
  FINISHED_SLOT,
  HEARTBEAT_SLOT,
  isPageJob,
  PARTIAL_SLOT,
  type PageJob,
  type PageReport,
  REPORT_HEADER_BYTES,
  STARTED_SLOT,
} from './page-job.ts';
import { renderPage } from './render-page.ts';

const CHANNELS = 4;

function openUnlessAborted(
  job: PageJob,
  isAborted: () => boolean,
): ReturnType<typeof readDocument> | undefined {
  try {
    return readDocument(job.bytes, {
      ...job.documentLimits,
      now: () => performance.now() + (isAborted() ? Number.MAX_SAFE_INTEGER : 0),
    });
  } catch (error) {
    if (isAborted()) return undefined;
    throw error;
  }
}

function drawStripes(job: PageJob): boolean {
  const status = new Int32Array(job.status);
  const isAborted = () => Atomics.load(status, ABORT_SLOT) !== 0;
  if (isAborted()) return false;
  const opened = openUnlessAborted(job, isAborted);
  if (opened === undefined) return false;
  const { document, pages } = opened;
  const budget = new PageBudget(job.pageLimits);
  budget.watch(() => {
    Atomics.add(status, HEARTBEAT_SLOT, 1);
    return isAborted();
  });
  const page = document.withPageBudget(budget, () => pages.page(job.pageIndex));
  if (page === undefined || page.kind === 'broken') return false;
  let paintFailed = false;
  const result = renderPage(document, page, job.longSidePixels, createFontCache(document), budget, {
    stripes: { index: job.stripeIndex, count: job.stripeCount, offset: 0 },
    onPaintFailure() {
      paintFailed = true;
    },
  });
  if (paintFailed) return false;
  if (result.completion.kind === 'partial') {
    if (result.completion.exhausted !== 'time') return false;
    Atomics.store(status, PARTIAL_SLOT, 1);
  }
  copyStripes(result.surface, job.pixels);
  if (job.stripeIndex > 0) return true;
  return writeReport(job.report, {
    problems: result.problems,
    problemCount: result.problemCount,
  });
}

function copyStripes(surface: Surface, shared: SharedArrayBuffer): void {
  const target = new Uint8Array(shared);
  const rowBytes = surface.width * CHANNELS;
  for (let row = 0; row < surface.height; row++) {
    if (!paintsRow(surface, row)) continue;
    target.set(surface.pixels.subarray(row * rowBytes, (row + 1) * rowBytes), row * rowBytes);
  }
}

function writeReport(shared: SharedArrayBuffer, report: PageReport): boolean {
  const encoded = new TextEncoder().encode(JSON.stringify(report));
  if (encoded.length > shared.byteLength - REPORT_HEADER_BYTES) return false;
  new Uint8Array(shared, REPORT_HEADER_BYTES).set(encoded);
  new Int32Array(shared, 0, 1)[0] = encoded.length;
  return true;
}

function run(job: PageJob): void {
  const status = new Int32Array(job.status);
  Atomics.add(status, STARTED_SLOT, 1);
  let drawn = false;
  try {
    drawn = drawStripes(job);
  } finally {
    if (!drawn) Atomics.store(status, FAILED_SLOT, 1);
    Atomics.add(status, FINISHED_SLOT, 1);
    Atomics.notify(status, FINISHED_SLOT);
  }
}

if (isPageJob(workerData)) run(workerData);
