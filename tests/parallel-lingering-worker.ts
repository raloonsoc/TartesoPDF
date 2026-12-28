import { writeFileSync } from 'node:fs';
import { workerData } from 'node:worker_threads';
import {
  ABORT_SLOT,
  DRAWING_STATE,
  DRAWN_STATE,
  FAILED_STATE,
  isPageJob,
  markState,
  type PageJob,
  stateSlot,
} from '../src/render/page-job.ts';

const LINGER_MILLISECONDS = 100;
const PATIENCE_MILLISECONDS = 10_000;

function busyUntil(isDone: () => boolean): void {
  const limit = performance.now() + PATIENCE_MILLISECONDS;
  while (!isDone() && performance.now() < limit);
}

function othersAreDrawing(status: Int32Array, workers: number): boolean {
  for (let other = 1; other < workers; other++) {
    if (Atomics.load(status, stateSlot(other)) !== DRAWING_STATE) return false;
  }
  return true;
}

function run(job: PageJob): void {
  const status = new Int32Array(job.status);
  markState(status, job.stripeIndex, DRAWING_STATE);
  if (job.stripeIndex === 0) {
    busyUntil(() => othersAreDrawing(status, job.stripeCount));
    markState(status, job.stripeIndex, FAILED_STATE);
    return;
  }
  busyUntil(() => Atomics.load(status, ABORT_SLOT) !== 0);
  const left = performance.now() + LINGER_MILLISECONDS;
  busyUntil(() => performance.now() >= left);
  const marker = process.env.TARTESOPDF_LINGERING_MARKER;
  if (marker !== undefined) writeFileSync(`${marker}-${job.stripeIndex}`, '');
  markState(status, job.stripeIndex, DRAWN_STATE);
}

if (isPageJob(workerData)) run(workerData);
