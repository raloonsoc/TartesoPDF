import { join } from 'node:path';
import { assembleKernel } from '../src/raster/kernel-module.ts';

const LINE_LENGTH = 90;
const target = join(import.meta.dir, '../src/raster/kernel-code.ts');
const encoded = assembleKernel().toBase64();
const lines: string[] = [];
for (let start = 0; start < encoded.length; start += LINE_LENGTH) {
  lines.push(`  '${encoded.slice(start, start + LINE_LENGTH)}'`);
}
await Bun.write(target, `export const KERNEL_CODE = [\n${lines.join(',\n')},\n].join('');\n`);
