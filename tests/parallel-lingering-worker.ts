import { writeFileSync } from 'node:fs';
import { workerData } from 'node:worker_threads';
import {
  ABORT_SLOT,
  FAILED_SLOT,
  FINISHED_SLOT,
  isPageJob,
  type PageJob,
  STARTED_SLOT,
} from '../src/render/page-job.ts';

const LINGER_MILLISECONDS = 100;
const PATIENCE_MILLISECONDS = 10_000;

function leave(status: Int32Array): void {
  Atomics.add(status, FINISHED_SLOT, 1);
  Atomics.notify(status, FINISHED_SLOT);
}

function busyUntil(isDone: () => boolean): void {
  const limit = performance.now() + PATIENCE_MILLISECONDS;
  while (!isDone() && performance.now() < limit);
}

function run(job: PageJob): void {
  const status = new Int32Array(job.status);
  Atomics.add(status, STARTED_SLOT, 1);
  if (job.stripeIndex === 0) {
    busyUntil(() => Atomics.load(status, STARTED_SLOT) === job.stripeCount);
    Atomics.store(status, FAILED_SLOT, 1);
    leave(status);
    return;
  }
  busyUntil(() => Atomics.load(status, ABORT_SLOT) !== 0);
  const left = performance.now() + LINGER_MILLISECONDS;
  busyUntil(() => performance.now() >= left);
  const marker = process.env.TARTESOPDF_LINGERING_MARKER;
  if (marker !== undefined) writeFileSync(`${marker}-${job.stripeIndex}`, '');
  leave(status);
}

if (isPageJob(workerData)) run(workerData);
