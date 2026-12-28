import { workerData } from 'node:worker_threads';
import { DRAWING_STATE, isPageJob, markState } from '../src/render/page-job.ts';

if (isPageJob(workerData)) {
  markState(new Int32Array(workerData.status), workerData.stripeIndex, DRAWING_STATE);
}
setInterval(() => {}, 1000);
