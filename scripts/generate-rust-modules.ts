import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const BUILT = join(ROOT, 'rust/target/wasm32-unknown-unknown/release');
const MODULES = [
  { file: 'tarteso_pixels.wasm', target: 'src/raster/pixel-code.ts', name: 'PIXEL_CODE' },
  { file: 'tarteso_coverage.wasm', target: 'src/raster/kernel-code.ts', name: 'KERNEL_CODE' },
  { file: 'tarteso_mesh.wasm', target: 'src/raster/mesh-code.ts', name: 'MESH_CODE' },
  { file: 'tarteso_inks.wasm', target: 'src/content/ink-code.ts', name: 'INK_CODE' },
  { file: 'tarteso_jpeg.wasm', target: 'src/images/jpeg-code.ts', name: 'JPEG_CODE' },
  { file: 'tarteso_jpx.wasm', target: 'src/images/jpx-code.ts', name: 'JPX_CODE' },
  {
    file: 'tarteso_calculator.wasm',
    target: 'src/content/calculator-code.ts',
    name: 'CALCULATOR_CODE',
  },
];

const build = Bun.spawnSync(['cargo', 'build', '--release', '--locked'], {
  cwd: join(ROOT, 'rust'),
  stdout: 'inherit',
  stderr: 'inherit',
});
if (build.exitCode !== 0) throw new Error('No se pudieron compilar los módulos de Rust');
for (const { file, target, name } of MODULES) {
  const encoded = (await Bun.file(join(BUILT, file)).bytes()).toBase64();
  await Bun.write(join(ROOT, target), `export const ${name} =\n  '${encoded}';\n`);
}
