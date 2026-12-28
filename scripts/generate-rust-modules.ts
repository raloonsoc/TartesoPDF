import { join } from 'node:path';

const LINE_LENGTH = 90;
const ROOT = join(import.meta.dir, '..');
const BUILT = join(ROOT, 'rust/target/wasm32-unknown-unknown/release');
const MODULES = [
  { file: 'tarteso_pixels.wasm', target: 'src/raster/pixel-code.ts', name: 'PIXEL_CODE' },
  { file: 'tarteso_jpeg.wasm', target: 'src/images/jpeg-code.ts', name: 'JPEG_CODE' },
];

const build = Bun.spawnSync(['cargo', 'build', '--release', '--locked'], {
  cwd: join(ROOT, 'rust'),
  stdout: 'inherit',
  stderr: 'inherit',
});
if (build.exitCode !== 0) throw new Error('No se pudieron compilar los módulos de Rust');
for (const { file, target, name } of MODULES) {
  const encoded = (await Bun.file(join(BUILT, file)).bytes()).toBase64();
  const lines: string[] = [];
  for (let start = 0; start < encoded.length; start += LINE_LENGTH) {
    lines.push(`  '${encoded.slice(start, start + LINE_LENGTH)}'`);
  }
  await Bun.write(
    join(ROOT, target),
    `export const ${name} = [\n${lines.join(',\n')},\n].join('');\n`,
  );
}
