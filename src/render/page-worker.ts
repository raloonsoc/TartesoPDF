import { workerData } from 'node:worker_threads';
import { adoptKernels } from '../content/calculator-kernel-cache.ts';
import { createFontCache, MAX_CACHED_FONTS } from '../content/font-cache.ts';
import { PageBudget } from '../cos/budget.ts';
import { paintsRow, type Surface } from '../raster/surface.ts';
import { readDocument } from './open-document.ts';
import {
  ABORT_SLOT,
  beatSlot,
  DRAWING_STATE,
  DRAWN_STATE,
  FAILED_STATE,
  isPageJob,
  markState,
  PARTIAL_SLOT,
  type PageJob,
  type PageReport,
  REPORT_HEADER_BYTES,
  sharedNow,
} from './page-job.ts';
import { renderPage } from './render-page.ts';

const CHANNELS = 4;

function drawStripes(job: PageJob, status: Int32Array, mustStop: () => boolean): boolean {
  if (mustStop()) return false;
  const beat = () => Atomics.add(status, beatSlot(job.stripeIndex), 1);
  const { document, pages } = readDocument(job.bytes, {
    ...job.documentLimits,
    now() {
      beat();
      return performance.now() + (mustStop() ? Number.MAX_SAFE_INTEGER : 0);
    },
  });
  if (mustStop()) return false;
  adoptKernels(document, job.kernels);
  const { maxFunctionMilliseconds: _decidedByTheCaller, ...pageLimits } = job.pageLimits;
  const budget = new PageBudget({
    ...pageLimits,
    maxMilliseconds: job.deadline - sharedNow(),
  });
  budget.watch(() => {
    beat();
    return Atomics.load(status, ABORT_SLOT) !== 0;
  });
  const page = document.withPageBudget(budget, () => pages.page(job.pageIndex));
  if (page === undefined || page.kind === 'broken') return false;
  let paintFailed = false;
  const fonts = createFontCache(document);
  const result = renderPage(document, page, job.longSidePixels, fonts, budget, {
    stripes: { index: job.stripeIndex, count: job.stripeCount, offset: 0 },
    onPaintFailure() {
      paintFailed = true;
    },
  });
  if (paintFailed || document.retentionDenied) return false;
  if (job.cachedFonts + fonts.size > MAX_CACHED_FONTS) return false;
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
  const mustStop = () => Atomics.load(status, ABORT_SLOT) !== 0 || sharedNow() >= job.deadline;
  markState(status, job.stripeIndex, DRAWING_STATE);
  let drawn = false;
  try {
    drawn = drawStripes(job, status, mustStop);
  } catch (error) {
    if (!mustStop()) throw error;
  } finally {
    markState(status, job.stripeIndex, drawn ? DRAWN_STATE : FAILED_STATE);
  }
}

if (isPageJob(workerData)) run(workerData);
