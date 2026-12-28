import { type PageJob, REPORT_HEADER_BYTES } from '../src/render/page-job.ts';

export function writeEmptyReport(job: PageJob): void {
  const encoded = new TextEncoder().encode(JSON.stringify({ problems: [], problemCount: 0 }));
  new Uint8Array(job.report, REPORT_HEADER_BYTES).set(encoded);
  new Int32Array(job.report, 0, 1)[0] = encoded.length;
}
