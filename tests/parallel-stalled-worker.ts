import { workerData } from 'node:worker_threads';
import { isPageJob, STARTED_SLOT } from '../src/render/page-job.ts';

if (isPageJob(workerData)) Atomics.add(new Int32Array(workerData.status), STARTED_SLOT, 1);
setInterval(() => {}, 1000);
