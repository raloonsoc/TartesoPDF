import type { ProcessResult } from '../arena/process.ts';
import { parseProtocolTimings } from '../arena/report.ts';

export type ColdRun = {
  readonly wall: number;
  readonly open: number;
  readonly page: number;
};

export type Draw =
  | { readonly kind: 'complete'; readonly run: ColdRun }
  | { readonly kind: 'partial' }
  | { readonly kind: 'failed' };

const PARTIAL_MARK = 'dibujada en parte';

export function classifyDraw(
  result: Pick<ProcessResult, 'exitCode' | 'stdout' | 'stderr' | 'wallSeconds'>,
): Draw {
  const { openSeconds, pageSeconds } = parseProtocolTimings(result.stdout);
  if (result.exitCode !== 0 || openSeconds === undefined || pageSeconds === undefined) {
    return { kind: 'failed' };
  }
  if (result.stderr.includes(PARTIAL_MARK)) return { kind: 'partial' };
  return {
    kind: 'complete',
    run: { wall: result.wallSeconds, open: openSeconds, page: pageSeconds },
  };
}
