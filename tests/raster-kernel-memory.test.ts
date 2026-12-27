import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

const PROBE = resolve(import.meta.dir, 'kernel-memory-probe.ts');
const MEBIBYTE = 1024 * 1024;

async function probe(scenario: string): Promise<unknown> {
  const child = Bun.spawn([process.execPath, PROBE, scenario], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  return JSON.parse(output);
}

for (const scenario of ['grow', 'instance']) {
  test(`si falla ${scenario === 'grow' ? 'el crecimiento de la memoria' : 'la creación de la instancia'}, el relleno da un RasterError y el siguiente funciona`, async () => {
    expect(await probe(scenario)).toEqual({
      name: 'RasterError',
      cause: 'RangeError',
      rowsAfterwards: 4,
    });
  });
}

test('un relleno con muchas aristas fuera de la vista no reserva memoria para ellas', async () => {
  expect(await probe('invisible')).toEqual({ grownBytes: 0, rows: 0, charges: [] });
});

test('un relleno cuyas filas quedan todas recortadas no reserva memoria', async () => {
  expect(await probe('clipped')).toEqual({ grownBytes: 0, rows: 0, charges: [] });
});

test('las aristas fuera de la vista no reservan memoria de trabajo ni cambian el resultado', async () => {
  const result = await probe('mostly-invisible');
  expect(result).toMatchObject({ rows: 4, charges: [46, 46, 46, 46], covered: [2, 2, 2, 2] });
  expect(result).toHaveProperty('grownBytes');
  const { grownBytes } = result as { grownBytes: number };
  expect(grownBytes).toBeLessThan(12 * MEBIBYTE);
});
