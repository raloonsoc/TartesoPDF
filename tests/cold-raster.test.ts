import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { rasterArea } from './cold/raster-tables.ts';

test('cada fichero de raster tiene un grupo en el desglose', async () => {
  const root = resolve(import.meta.dir, '../src/raster');
  const unassigned: string[] = [];
  for await (const file of new Bun.Glob('*.ts').scan(root)) {
    if (rasterArea(`src/raster/${file}`) === undefined) unassigned.push(file);
  }
  expect(unassigned).toEqual([]);
});
