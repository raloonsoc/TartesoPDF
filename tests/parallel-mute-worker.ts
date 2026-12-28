import { workerData } from 'node:worker_threads';
import { FINISHED_SLOT, isPageJob, STARTED_SLOT } from '../src/render/page-job.ts';

if (isPageJob(workerData)) {
  const status = new Int32Array(workerData.status);
  Atomics.add(status, STARTED_SLOT, 1);
  Atomics.add(status, FINISHED_SLOT, 1);
  Atomics.notify(status, FINISHED_SLOT);
}
