import { workerData } from 'node:worker_threads';
import { FAILED_STATE, isPageJob, markState } from '../src/render/page-job.ts';

if (isPageJob(workerData)) {
  markState(new Int32Array(workerData.status), workerData.stripeIndex, FAILED_STATE);
}
throw new Error('worker roto a propósito');
