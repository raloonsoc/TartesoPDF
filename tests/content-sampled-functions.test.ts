import { describe, expect, spyOn, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { compileFunction } from '../src/content/pdf-function.ts';
import {
  createSampleTaps,
  CUBIC_TAPS,
  setCubicTaps,
  setLinearTaps,
} from '../src/content/sample-taps.ts';
import { BudgetExhaustedError, PageBudget } from '../src/cos/budget.ts';
import { buildContentPage } from './content-fixtures.ts';

function compileSampled(entries: string, samples: Uint8Array) {
  const { document, page } = buildContentPage({
    resources: '<< /F 10 0 R >>',
    extraObjects: [
      [
        10,
        {
          dictionary: `/FunctionType 0 /Filter /FlateDecode ${entries}`,
          data: deflateSync(samples, { level: 1 }),
        },
      ],
    ],
  });
  const entry = page.resources?.entries.get('F');
  if (entry === undefined) throw new Error('Falta la función de la prueba');
  return { document, compile: () => compileFunction(document, entry) };
}

function arrayOf(count: number, value: string): string {
  return Array.from({ length: count }, () => value).join(' ');
}

function evaluate(
  compiled: ReturnType<ReturnType<typeof compileSampled>['compile']>,
  inputs: readonly number[],
): number[] {
  const outputs = new Float64Array(compiled.outputCount);
  compiled.evaluate(Float64Array.from(inputs), outputs, 0);
  return [...outputs];
}

const LAST_SIZE = 512;
const BINARY_DIMENSIONS = 12;

function countingSamples(): Uint8Array {
  const corners = 1 << BINARY_DIMENSIONS;
  const data = new Uint8Array(corners * LAST_SIZE * 2);
  for (let last = 0; last < LAST_SIZE; last++) {
    for (let corner = 0; corner < corners; corner++) {
      let ones = 0;
      for (let bit = 0; bit < BINARY_DIMENSIONS; bit++) ones += (corner >> bit) & 1;
      const value = ones * 100 + last;
      const offset = (last * corners + corner) * 2;
      data[offset] = value >> 8;
      data[offset + 1] = value & 0xff;
    }
  }
  return data;
}

function thirteenInputs() {
  return compileSampled(
    `/Domain [${arrayOf(13, '0 1')}] /Range [0 65535] /Size [${arrayOf(12, '2')} ${LAST_SIZE}] /BitsPerSample 16`,
    countingSamples(),
  );
}

describe('función PDF muestreada', () => {
  test('interpola 13 entradas y más de 1048576 muestras', () => {
    const compiled = thirteenInputs().compile();

    const [result] = evaluate(compiled, [...Array.from({ length: 12 }, () => 0.5), 0.25]);

    expect(result).toBeCloseTo(12 * 50 + 0.25 * 511, 9);
  });

  test('en una esquina devuelve su muestra', () => {
    const compiled = thirteenInputs().compile();

    const inputs = [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1];

    expect(evaluate(compiled, inputs)).toEqual([3 * 100 + 511]);
  });

  test('no interpola las dimensiones de tamaño 1', () => {
    const compiled = compileSampled(
      '/Domain [0 1 0 1] /Range [0 255] /Size [1 2] /BitsPerSample 8',
      Uint8Array.of(10, 30),
    ).compile();

    expect(evaluate(compiled, [0.7, 0.5])).toEqual([20]);
  });

  test('admite 32 entradas de tamaño 1', () => {
    const compiled = compileSampled(
      `/Domain [${arrayOf(32, '0 1')}] /Range [0 255] /Size [${arrayOf(32, '1')}] /BitsPerSample 8`,
      Uint8Array.of(99),
    ).compile();

    expect(
      evaluate(
        compiled,
        Array.from({ length: 32 }, () => 0.5),
      ),
    ).toEqual([99]);
  });

  test('da bit a bit el resultado de la fórmula directa', () => {
    const sizes = [5, 1, 3, 4, 2];
    const count = sizes.reduce((total, size) => total * size, 1);
    const samples = Uint8Array.from({ length: count * 2 }, (_, index) => (index * 89 + 17) % 251);
    const compiled = compileSampled(
      `/Domain [${arrayOf(5, '0 1')}] /Range [-1000 1000 -1000 1000] /Size [${sizes.join(' ')}] /BitsPerSample 8 /Order 3 /Decode [-0.7 1.3 0.1 2.9]`,
      samples,
    ).compile();

    for (const inputs of [
      [0.13, 0.4, 0.71, 0.29, 0.93],
      [0.5, 0.2, 0.5, 1, 0],
      [0, 0, 0.3, 0.6, 1],
    ]) {
      expect(evaluate(compiled, inputs)).toEqual(directFormula(sizes, samples, inputs));
    }
  });

  test('rechaza más de 32 entradas', () => {
    const { compile } = compileSampled(
      `/Domain [${arrayOf(33, '0 1')}] /Range [0 255] /Size [${arrayOf(33, '1')}] /BitsPerSample 8`,
      Uint8Array.of(1),
    );

    expect(compile).toThrow('32 entradas');
  });

  test('rechaza más de 16777216 muestras', () => {
    const { compile } = compileSampled(
      '/Domain [0 1] /Range [0 1] /Size [16777217] /BitsPerSample 8',
      Uint8Array.of(1),
    );

    expect(compile).toThrow('16777216 muestras');
  });

  test('rechaza unas muestras de más de 32 MiB descomprimidas', () => {
    const { compile } = compileSampled(
      '/Domain [0 1] /Range [0 1] /Size [16777216] /BitsPerSample 32',
      new Uint8Array(32 * 1024 * 1024 + 1),
    );

    expect(compile).toThrow('tope');
  });

  test('corta una función cuyo coste agota el presupuesto de la página', () => {
    const { document, compile } = thirteenInputs();
    const compiled = compile();
    const inputs = Array.from({ length: 13 }, () => 0.3);
    const budget = new PageBudget({ maxWork: 20_000 });

    expect(() =>
      document.withPageBudget(budget, () => {
        for (let count = 0; count < 3; count++) evaluate(compiled, inputs);
      }),
    ).toThrow(BudgetExhaustedError);
  });

  test('corta muchas evaluaciones pequeñas cuando su suma agota el presupuesto', () => {
    const { document, compile } = thirteenInputs();
    const compiled = compile();
    const inputs = [...Array.from({ length: 8 }, () => 0.5), ...Array.from({ length: 5 }, () => 0)];
    const budget = new PageBudget({ maxWork: 100_000 });

    expect(() =>
      document.withPageBudget(budget, () => {
        for (let count = 0; count < 1000; count++) evaluate(compiled, inputs);
      }),
    ).toThrow(BudgetExhaustedError);
  });

  test('cobra por partes una evaluación larga, para poder cortarla a medias', () => {
    const { document, compile } = thirteenInputs();
    const compiled = compile();
    const charge = spyOn(document, 'chargeWork');

    evaluate(
      compiled,
      Array.from({ length: 13 }, () => 0.3),
    );

    const units = charge.mock.calls.map(([amount]) => amount);
    expect(units.length).toBeGreaterThan(1);
    expect(units.reduce((total, amount) => total + amount, 0)).toBe(1 << 13);
  });

  test('una entrada de tamaño 1 no impide la interpolación cúbica de las demás', () => {
    const compiled = compileSampled(
      `/Domain [${arrayOf(5, '0 1')}] /Range [0 255] /Size [4 4 4 4 1] /BitsPerSample 8 /Order 3`,
      Uint8Array.from({ length: 256 }, (_, index) => (index % 4 === 1 ? 255 : 0)),
    ).compile();

    expect(evaluate(compiled, [0.5, 0, 0, 0, 0])).toEqual([(255 * 9) / 16]);
  });
});

function directFormula(
  sizes: readonly number[],
  samples: Uint8Array,
  inputs: readonly number[],
): number[] {
  const decode = [-0.7, 1.3, 0.1, 2.9];
  const taps = createSampleTaps(sizes.length);
  const counts = sizes.map((size) => (size < CUBIC_TAPS ? 2 : CUBIC_TAPS));
  sizes.forEach((size, dimension) => {
    const coordinate = (inputs[dimension] ?? 0) * (size - 1);
    if (counts[dimension] === CUBIC_TAPS) setCubicTaps(taps, dimension, coordinate, size);
    else setLinearTaps(taps, dimension, coordinate, size);
  });
  const outputs = [0, 0];
  const total = counts.reduce((product, taken) => product * taken, 1);
  for (let combination = 0; combination < total; combination++) {
    let rest = combination;
    let weight = 1;
    let index = 0;
    let stride = 1;
    sizes.forEach((size, dimension) => {
      const taken = counts[dimension] ?? 2;
      const tap = dimension * CUBIC_TAPS + (rest % taken);
      rest = Math.floor(rest / taken);
      weight *= taps.weights[tap] ?? 0;
      index += (taps.indices[tap] ?? 0) * stride;
      stride *= size;
    });
    if (weight === 0) continue;
    for (let channel = 0; channel < 2; channel++) {
      const low = decode[2 * channel] ?? 0;
      const high = decode[2 * channel + 1] ?? 1;
      const value = low + ((samples[index * 2 + channel] ?? 0) / 255) * (high - low);
      outputs[channel] = (outputs[channel] ?? 0) + value * weight;
    }
  }
  return outputs;
}
