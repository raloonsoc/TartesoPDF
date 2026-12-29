import { describe, expect, test } from 'bun:test';
import { ImageError } from '../src/images/image-error.ts';
import { synthesize } from '../src/images/jpx-dwt.ts';
import { LIFTS as LIFT_CODES, openJpxModule } from '../src/images/jpx-module.ts';

const SCALE = 1.230174104914001;
const LIFTS = [0.443506852043971, 0.882911075530934, -0.052980118572961, -1.586134342059924];
const SIZES = [
  [2, 2],
  [3, 5],
  [7, 4],
  [9, 9],
  [16, 3],
  [17, 6],
  [18, 7],
  [33, 10],
  [64, 5],
] as const;
const CORNERS = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
] as const;

function noise(length: number, range: number): number[] {
  let state = 3;
  return Array.from({ length }, () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return ((state >>> 8) % (2 * range)) - range;
  });
}

function mirrored(line: readonly number[], index: number): number {
  const last = line.length - 1;
  if (index < 0) return line[-index] ?? 0;
  return line[index > last ? 2 * last - index : index] ?? 0;
}

function lifted(
  line: number[],
  first: number,
  change: (value: number, around: number) => number,
): void {
  for (let index = first; index < line.length; index += 2) {
    const around = mirrored(line, index - 1) + mirrored(line, index + 1);
    line[index] = change(line[index] ?? 0, around);
  }
}

function reversibleLine(line: number[], parity: number): void {
  lifted(line, parity, (value, around) => value - Math.floor((around + 2) / 4));
  lifted(line, parity ^ 1, (value, around) => value + Math.floor(around / 2));
}

function irreversibleLine(line: number[], parity: number): void {
  for (const [index, value] of line.entries()) {
    line[index] = (index + parity) % 2 === 0 ? value * SCALE : value / SCALE;
  }
  for (const [step, factor] of LIFTS.entries()) {
    lifted(line, parity ^ (step & 1), (value, around) => value - factor * around);
  }
}

function reference(
  data: readonly number[],
  width: number,
  height: number,
  [x0, y0]: readonly [number, number],
  transform: (line: number[], parity: number) => void,
): number[] {
  const rows = Array.from({ length: height }, (_, row) =>
    data.slice(row * width, (row + 1) * width),
  );
  for (const row of rows) transform(row, x0);
  const columns = Array.from({ length: width }, (_, x) => rows.map((row) => row[x] ?? 0));
  for (const column of columns) transform(column, y0);
  return rows.flatMap((row, y) => row.map((_, x) => columns[x]?.[y] ?? 0));
}

describe('síntesis de ondículas del módulo de JPEG 2000', () => {
  test.each(SIZES)(
    'la reversible de %i×%i sigue la norma en cualquier esquina',
    (width, height) => {
      for (const corner of CORNERS) {
        const values = noise(width * height, 500);
        const module = openJpxModule(values.length);
        const data = module.reserve(values.length, true);
        data.set(values);

        synthesize(module, data, { width, height, x0: corner[0], y0: corner[1] }, () => {});

        expect([...data]).toEqual(reference(values, width, height, corner, reversibleLine));
      }
    },
  );

  test.each(SIZES)(
    'la irreversible de %i×%i sigue la norma en cualquier esquina',
    (width, height) => {
      for (const corner of CORNERS) {
        const values = noise(width * height, 500);
        const module = openJpxModule(values.length);
        const data = module.reserve(values.length, false);
        data.set(values);

        synthesize(module, data, { width, height, x0: corner[0], y0: corner[1] }, () => {});

        const expected = reference(values, width, height, corner, irreversibleLine);
        const furthest = Math.max(
          ...expected.map((value, index) => Math.abs(value - (data[index] ?? 0))),
        );
        expect(furthest).toBeLessThan(0.01);
      }
    },
  );
});

describe('muestras guardadas por el módulo de JPEG 2000', () => {
  test.each([
    [8, new Uint8Array(7), [0, 0, 28, 128, 129, 255, 255]],
    [12, new Uint16Array(7), [0, 1748, 1948, 2048, 2049, 2247, 4095]],
  ])('con %i bits se centran y se limitan', (depth, output, expected) => {
    for (const reversible of [true, false]) {
      const module = openJpxModule(7);
      const samples = module.reserve(7, reversible);
      samples.set([-90_000, -300, -100, 0, 1, 199, 2 ** 30]);
      output.fill(7);

      module.storeSamples(samples, 0, 7, depth, output);

      expect([...output]).toEqual(expected);
    }
  });

  test('un tramo se guarda en su sitio y no toca el resto', () => {
    const module = openJpxModule(6);
    const samples = module.reserve(6, true);
    samples.set([1, 2, 3, 4, 5, 6]);
    const output = new Uint8Array(6);

    module.storeSamples(samples, 2, 3, 8, output);

    expect([...output]).toEqual([0, 0, 131, 132, 133, 0]);
  });
});

test('un módulo al que le faltan funciones se rechaza al abrirlo', () => {
  const held = openJpxModule(1);
  const memory = new WebAssembly.Memory({ initial: 32 });
  const Instance = WebAssembly.Instance;
  const incomplete = () => ({ exports: { memory, begin_block: () => 0 } });
  Reflect.set(WebAssembly, 'Instance', function IncompleteInstance() {
    return incomplete();
  });

  try {
    expect(() => openJpxModule(1)).toThrow(ImageError);
  } finally {
    Reflect.set(WebAssembly, 'Instance', Instance);
    held.release();
  }
});

test('una rejilla de dos filas usa la misma fila como vecina de arriba y de abajo', () => {
  const module = openJpxModule(6);
  const samples = module.reserve(6, true);
  samples.set([10, 20, 5, 7, 0, 0]);
  module.liftRow(samples, 0, 2, 2, 2, LIFT_CODES.update);

  expect([...samples.subarray(0, 4)]).toEqual([7, 16, 5, 7]);
  module.release();
});
