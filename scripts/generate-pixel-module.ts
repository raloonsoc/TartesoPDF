import { join } from 'node:path';

const LINE_LENGTH = 90;
const crate = join(import.meta.dir, '../rust');
const built = join(crate, 'target/wasm32-unknown-unknown/release/tarteso_pixels.wasm');
const target = join(import.meta.dir, '../src/raster/pixel-code.ts');

const build = Bun.spawnSync(['cargo', 'build', '--release', '--locked'], {
  cwd: crate,
  stdout: 'inherit',
  stderr: 'inherit',
});
if (build.exitCode !== 0) throw new Error('No se pudo compilar el módulo de píxeles');
const encoded = (await Bun.file(built).bytes()).toBase64();
const lines: string[] = [];
for (let start = 0; start < encoded.length; start += LINE_LENGTH) {
  lines.push(`  '${encoded.slice(start, start + LINE_LENGTH)}'`);
}
await Bun.write(target, `export const PIXEL_CODE = [\n${lines.join(',\n')},\n].join('');\n`);
