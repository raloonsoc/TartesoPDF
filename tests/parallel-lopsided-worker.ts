import { workerData } from 'node:worker_threads';
import {
  ABORT_SLOT,
  beatSlot,
  DRAWING_STATE,
  DRAWN_STATE,
  isPageJob,
  markState,
  type PageJob,
} from '../src/render/page-job.ts';

const ALIVE_MILLISECONDS = 8000;
const BEAT_MILLISECONDS = 20;

function run(job: PageJob): void {
  const status = new Int32Array(job.status);
  markState(status, job.stripeIndex, DRAWING_STATE);
  const limit = performance.now() + ALIVE_MILLISECONDS;
  while (Atomics.load(status, ABORT_SLOT) === 0 && performance.now() < limit) {
    if (job.stripeIndex === 0) Atomics.add(status, beatSlot(job.stripeIndex), 1);
    Atomics.wait(status, ABORT_SLOT, 0, BEAT_MILLISECONDS);
  }
  markState(status, job.stripeIndex, DRAWN_STATE);
}

if (isPageJob(workerData)) run(workerData);
