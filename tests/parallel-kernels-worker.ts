import { workerData } from 'node:worker_threads';
import {
  DRAWING_STATE,
  DRAWN_STATE,
  isPageJob,
  markState,
  REPORT_HEADER_BYTES,
} from '../src/render/page-job.ts';

if (isPageJob(workerData)) {
  const status = new Int32Array(workerData.status);
  markState(status, workerData.stripeIndex, DRAWING_STATE);
  if (workerData.stripeIndex === 0) {
    const report = { problems: [`funciones: ${workerData.kernels.size}`], problemCount: 1 };
    const encoded = new TextEncoder().encode(JSON.stringify(report));
    new Uint8Array(workerData.report, REPORT_HEADER_BYTES).set(encoded);
    new Int32Array(workerData.report, 0, 1)[0] = encoded.length;
  }
  markState(status, workerData.stripeIndex, DRAWN_STATE);
}
