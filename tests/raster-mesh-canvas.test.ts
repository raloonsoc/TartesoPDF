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
  canvas.reserveVertices(4).set(vertices);
  canvas.drawStrip(0, 6, 1);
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
  canvas.reserveVertices(3).set(triangle);
  expect(() => canvas.draw(0, 3, 6)).toThrow('presupuesto');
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
  canvas.reserveVertices(4).set(vertices);
  canvas.drawStrip(0, 6, 1);
  const values = covered(canvas);
  expect(values.slice(0, 4 * 8).filter((value) => value === 0)).toEqual([]);
  expect(values.slice(4 * 8).filter((value) => value !== 0)).toEqual([]);
});

test('un triángulo ancho cubre los mismos píxeles que dos mitades estrechas', () => {
  const wide = { left: 0, top: 0, right: 40, bottom: 10 };
  const corners = [0, 0, 1, 40, 0, 1, 0, 10, 1];
  const middle = [20, 0, 1];
  const whole = new MeshCanvas(wide, 1, false, () => {});
  whole.reserveVertices(3).set(corners);
  whole.draw(0, 3, 6);
  const halves = new MeshCanvas(wide, 1, false, () => {});
  halves.reserveVertices(4).set([...corners, ...middle]);
  halves.draw(0, 9, 6);
  halves.draw(9, 3, 6);
  const out = new Float64Array(1);
  let painted = 0;
  for (let row = 0; row < 10; row++) {
    for (let column = 0; column < 40; column++) {
      const inside = 10 * (column + 0.5) + 40 * (row + 0.5) <= 400;
      expect(whole.read(column, row, out)).toBe(inside);
      expect(halves.read(column, row, out)).toBe(inside);
      if (inside) painted++;
    }
  }
  expect(painted).toBeGreaterThan(0);
  expect(whole.painted).toEqual({ left: 0, top: 0, right: 38, bottom: 10 });
});

test('un parche mezcla los colores de sus cuatro esquinas según su posición', () => {
  const canvas = new MeshCanvas(window, 1, true, () => {});
  canvas.reserveVertices(4).set([0, 0, 0, 0, 8, 0, 1, 0, 0, 8, 0, 1, 8, 8, 1, 1]);
  canvas.beginPatch(Float64Array.of(0, 10, 30, 20));
  canvas.drawStrip(0, 8, 1);
  const values = covered(canvas);
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) {
      const expected = (20 * (column + 0.5) + 10 * (row + 0.5)) / 8;
      expect(values[row * 8 + column]).toBeCloseTo(expected, 5);
    }
  }
});

test('dentro de un parche plegado se queda delante el parámetro mayor', () => {
  const canvas = new MeshCanvas(window, 1, true, () => {});
  const sheet = (v: number) => [0, 0, 0, v, 8, 0, 1, v, 0, 8, 0, v, 8, 8, 1, v];
  canvas.reserveVertices(8).set([...sheet(1), ...sheet(0)]);
  canvas.beginPatch(Float64Array.of(1, 10, 10, 1));
  canvas.drawStrip(0, 8, 1);
  canvas.drawStrip(16, 24, 1);
  expect(covered(canvas).every((value) => value === 10)).toBe(true);
  canvas.beginPatch(Float64Array.of(1, 10, 10, 1));
  canvas.drawStrip(16, 24, 1);
  expect(covered(canvas).every((value) => value === 1)).toBe(true);
});
