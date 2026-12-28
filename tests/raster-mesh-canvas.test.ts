import { expect, test } from 'bun:test';
import { MeshCanvas } from '../src/raster/mesh-canvas.ts';
import { RasterError } from '../src/raster/raster-error.ts';

const window = { left: 0, top: 0, right: 8, bottom: 8 };
const vertices = Float64Array.of(0, 0, 1, 8, 0, 1, 0, 8, 1, 8, 8, 2);

function covered(canvas: MeshCanvas): number[] {
  const out = new Float64Array(1);
  const values: number[] = [];
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) {
      values.push(canvas.read(column, row, out) ? (out[0] ?? 0) : 0);
    }
  }
  return values;
}

test('dos triángulos que comparten una arista por los centros no dejan huecos', () => {
  const canvas = new MeshCanvas(window, 1, false, () => {});
  canvas.draw(vertices, 0, 3, 6);
  canvas.draw(vertices, 3, 6, 9);
  expect(covered(canvas).filter((value) => value === 0)).toEqual([]);
});

test('el trabajo se cobra antes de recorrer los píxeles de un triángulo grande', () => {
  const huge = { left: 0, top: 0, right: 2000, bottom: 2000 };
  let charged = 0;
  const canvas = new MeshCanvas(huge, 1, false, (units) => {
    charged += units;
    if (charged > 2000 * 2000 * 6) throw new Error('presupuesto');
  });
  const triangle = Float64Array.of(0, 0, 1, 4000, 0, 1, 0, 4000, 1);
  expect(() => canvas.draw(triangle, 0, 3, 6)).toThrow('presupuesto');
  expect(canvas.painted).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
});

test('un lienzo mayor que el tope no se reserva ni se cobra', () => {
  const huge = { left: 0, top: 0, right: 100_000, bottom: 100_000 };
  let charged = 0;
  expect(
    () =>
      new MeshCanvas(huge, 3, false, (units) => {
        charged += units;
      }),
  ).toThrow(RasterError);
  expect(charged).toBe(0);
});

test('en un hilo con franjas solo calcula las filas propias', () => {
  const stripes = { index: 0, count: 2, offset: 12 };
  const canvas = new MeshCanvas(window, 1, false, () => {}, stripes);
  canvas.draw(vertices, 0, 3, 6);
  canvas.draw(vertices, 3, 6, 9);
  const values = covered(canvas);
  expect(values.slice(0, 4 * 8).filter((value) => value === 0)).toEqual([]);
  expect(values.slice(4 * 8).filter((value) => value !== 0)).toEqual([]);
});
