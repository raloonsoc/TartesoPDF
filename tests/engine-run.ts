import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAIN = join(import.meta.dir, '../src/cli/main.ts');
const PROBE = join(import.meta.dir, 'peak-memory-probe.ts');

export type EngineRun = {
  readonly directory: string;
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly longSide: number;
  readonly page: number;
  readonly maxSeconds: number;
};

export function runEngine({ directory, name, bytes, longSide, page, maxSeconds }: EngineRun) {
  const file = join(directory, `${name}.pdf`);
  writeFileSync(file, bytes);
  const peakFile = join(directory, `${name}.peak`);
  const output = join(directory, name);
  const child = Bun.spawnSync({
    cmd: [process.execPath, '--preload', PROBE, MAIN, file, String(longSide), output, String(page)],
    env: { ...process.env, PEAK_MEMORY_FILE: peakFile },
    timeout: maxSeconds * 1000,
  });
  const residentBytes =
    process.platform === 'linux'
      ? Number.parseInt(readFileSync(peakFile, 'latin1'), 10) * 1024
      : (child.resourceUsage?.maxRSS ?? Number.POSITIVE_INFINITY);
  return {
    exitCode: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
    residentBytes,
  };
}
