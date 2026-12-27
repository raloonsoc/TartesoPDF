import { readFileSync, writeFileSync } from 'node:fs';

const output = process.env['PEAK_MEMORY_FILE'];
if (output !== undefined && process.platform === 'linux') {
  process.on('exit', () => {
    const peak = /^VmHWM:\s+(\d+) kB$/m.exec(readFileSync('/proc/self/status', 'latin1'));
    writeFileSync(output, peak?.[1] ?? '');
  });
}
