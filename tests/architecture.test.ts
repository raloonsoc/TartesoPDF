import { expect, test } from 'bun:test';
import { join, relative, resolve, sep } from 'node:path';

const SOURCE_ROOT = resolve(import.meta.dir, '../src');

const ALLOWED_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  filters: [],
  raster: ['wasm'],
  wasm: [],
  fonts: [],
  images: [],
  cos: ['filters'],
  content: ['cos', 'fonts', 'images', 'wasm'],
  render: ['cos', 'content', 'fonts', 'images', 'raster'],
  cli: ['render'],
};

function moduleOf(path: string): string {
  return relative(SOURCE_ROOT, path).split(sep)[0] ?? '';
}

test('cada módulo importa solo lo que permite la arquitectura', async () => {
  const transpiler = new Bun.Transpiler({ loader: 'ts' });
  const violations: string[] = [];
  for await (const file of new Bun.Glob('**/*.ts').scan(SOURCE_ROOT)) {
    const path = join(SOURCE_ROOT, file);
    const from = moduleOf(path);
    const allowed = ALLOWED_IMPORTS[from];
    if (!allowed) violations.push(`${file}: módulo desconocido "${from}"`);
    for (const { path: target } of transpiler.scanImports(await Bun.file(path).text())) {
      if (!target.startsWith('.')) {
        if (!/^(node|bun):/.test(target)) violations.push(`${file}: paquete externo "${target}"`);
        continue;
      }
      const to = resolve(path, '..', target);
      if (!to.startsWith(SOURCE_ROOT + sep)) {
        if (from !== 'cli' || !to.endsWith(`${sep}package.json`)) {
          violations.push(`${file}: sale de src con "${target}"`);
        }
        continue;
      }
      if (moduleOf(to) !== from && !allowed?.includes(moduleOf(to))) {
        violations.push(`${file}: ${from} no puede importar ${moduleOf(to)}`);
      }
    }
  }
  expect(violations).toEqual([]);
});
