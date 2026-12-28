import { workerData } from 'node:worker_threads';
import {
  ABORT_SLOT,
  DRAWN_STATE,
  FAILED_STATE,
  isPageJob,
  markState,
  type PageJob,
} from '../src/render/page-job.ts';
import { writeEmptyReport } from './parallel-report.ts';

function run(job: PageJob): void {
  const status = new Int32Array(job.status);
  Atomics.wait(status, ABORT_SLOT, 0, 100);
  if (job.stripeIndex === 0) writeEmptyReport(job);
  markState(status, job.stripeIndex, job.stripeIndex === 0 ? DRAWN_STATE : FAILED_STATE);
}

if (isPageJob(workerData)) run(workerData);
