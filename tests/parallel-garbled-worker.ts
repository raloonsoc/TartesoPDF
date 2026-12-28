import { workerData } from 'node:worker_threads';
import { DRAWN_STATE, isPageJob, markState, REPORT_HEADER_BYTES } from '../src/render/page-job.ts';

if (isPageJob(workerData)) {
  new Uint8Array(workerData.report, REPORT_HEADER_BYTES).set(new TextEncoder().encode('{'));
  new Int32Array(workerData.report, 0, 1)[0] = 1;
  markState(new Int32Array(workerData.status), workerData.stripeIndex, DRAWN_STATE);
}
