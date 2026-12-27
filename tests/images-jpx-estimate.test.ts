import { describe, expect, test } from 'bun:test';
import { decodeJpx } from '../src/images/jpx.ts';
import { createJpxBudget } from '../src/images/jpx-budget.ts';
import { fromBase64 } from './ccitt-fixtures.ts';
import { RAMP_TILED_GRAY } from './jpx-ramp-fixtures.ts';

const SIDE = 128;
const data = fromBase64(RAMP_TILED_GRAY);

function workToDecode(): number {
  const budget = createJpxBudget();
  const whole = budget.work;
  decodeJpx(data, undefined, { budget });
  return whole - budget.work;
}

function decodeWithWork(work: number, reducible: boolean) {
  const budget = createJpxBudget();
  budget.work = work;
  let charged = 0;
  const counted = { ...budget, chargeWork: (units: number) => (charged += units) };
  const image = decodeJpx(data, undefined, { budget: counted, reducible });
  return { image, charged };
}

describe('estimación de un JPEG 2000 en baldosas antes de decodificarlo', () => {
  test('reduce la imagen que agotaría el presupuesto de trabajo del códec', () => {
    const { image } = decodeWithWork(Math.floor(workToDecode() / 2), true);

    expect(image.problem).toBeUndefined();
    expect(image.extent?.width).toBe(SIDE / 2);
  });

  test('empieza en la reducción que cabe sin gastar antes el intento completo', () => {
    const full = workToDecode();

    const { charged } = decodeWithWork(Math.floor(full / 2), true);

    expect(charged).toBeLessThan(full * 0.75);
  });

  test('decodifica entera la imagen que cabe justo en el presupuesto', () => {
    const { image } = decodeWithWork(workToDecode(), true);

    expect(image.extent).toBeUndefined();
  });

  test('no reintenta cuando lo agotado es el presupuesto de la página', () => {
    const exhausted = new Error('presupuesto de la página');
    let calls = 0;
    const budget = createJpxBudget(() => {
      calls += 1;
      if (calls > 1) throw exhausted;
    });

    expect(() => decodeJpx(data, undefined, { budget, reducible: true })).toThrow(exhausted);
    expect(calls).toBe(2);
  });
});
