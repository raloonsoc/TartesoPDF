import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { KERNEL_CODE } from '../src/raster/kernel-code.ts';
import { assembleKernel } from '../src/raster/kernel-module.ts';

test('el módulo guardado coincide con su fuente: regenéralo con bun scripts/generate-raster-kernel.ts', () => {
  expect(KERNEL_CODE).toBe(assembleKernel().toBase64());
});

test('el módulo generado es WebAssembly válido', () => {
  expect(WebAssembly.validate(Uint8Array.fromBase64(KERNEL_CODE))).toBe(true);
});

test('una superficie sin nada que rellenar no compila ningún módulo', async () => {
  const fill = resolve(import.meta.dir, '../src/raster/fill.ts');
  const surface = resolve(import.meta.dir, '../src/raster/surface.ts');
  const script = `
    let compiled = 0;
    const Original = WebAssembly.Module;
    WebAssembly.Module = new Proxy(Original, {
      construct(target, args) {
        compiled++;
        return Reflect.construct(target, args);
      },
    });
    const { fillPath } = await import(${JSON.stringify(fill)});
    const { createSurface } = await import(${JSON.stringify(surface)});
    const color = { red: 0, green: 0, blue: 0 };
    const surface = createSurface(8, 8, color);
    fillPath(surface, { verbs: new Uint8Array(0), points: new Float64Array(0) }, 'nonzero', color);
    const before = compiled;
    const points = Float64Array.of(1, 1, 7, 1, 7, 7);
    fillPath(surface, { verbs: Uint8Array.of(0, 1, 1, 4), points }, 'nonzero', color);
    process.stdout.write(before + ' ' + compiled);
  `;
  const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'inherit' });
  expect(await new Response(child.stdout).text()).toBe('0 1');
});
