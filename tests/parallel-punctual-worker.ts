import { writeFileSync } from 'node:fs';
import { workerData } from 'node:worker_threads';
import { DRAWN_STATE, isPageJob, markState, type PageJob } from '../src/render/page-job.ts';
import { writeEmptyReport } from './parallel-report.ts';

function run(job: PageJob): void {
  const marker = process.env.TARTESOPDF_DEADLINE_MARKER;
  if (job.stripeIndex === 0) {
    if (marker !== undefined) writeFileSync(marker, String(job.deadline));
    writeEmptyReport(job);
  }
  markState(new Int32Array(job.status), job.stripeIndex, DRAWN_STATE);
}

if (isPageJob(workerData)) run(workerData);
