import { describe, expect, test } from 'bun:test';
import {
  compileCalculatorKernel,
  instantiateCalculatorKernel,
} from '../src/content/calculator-kernel.ts';
import { UncompilableError } from '../src/content/calculator-graph.ts';
import { parseCalculatorProgram } from '../src/content/calculator-program.ts';
import { differences, generate } from './calculator-differential.ts';
import { openPage, stream } from './page-fixtures.ts';

const LOTS = 8;
const PROGRAMS_PER_LOT = 500;
const UNIT = [0, 1];
const encode = (source: string) => new TextEncoder().encode(source);

const chain = (first: string, steps: number, last: string) =>
  `{ ${first} ${'1 index 0 gt {1 add} if '.repeat(steps)}1 index 0 gt {${last}} if }`;

describe('la función compilada no da por cierto lo que no está demostrado', () => {
  test.each([
    [
      'una cadena de if cuyo valor pasa de entero a real',
      chain('0', 7, `0.5 add ${'1 add '.repeat(4200)}`),
      [UNIT, UNIT, UNIT],
      [
        [0, 1, 0],
        [0, 1, 1],
        [0, 1, 0],
      ],
    ],
    [
      'una cadena de if que pasa a real en memoria local',
      chain('0', 8, '0.5 add'),
      [UNIT, UNIT, UNIT],
      [
        [0, 1, 0],
        [0, 1, 1],
        [0, 1, 0],
      ],
    ],
    ['dos not tras desbordar', '{ cvi 2147483647 add not not 0 lt }', [UNIT], [[1], [0]]],
    ['dos not sobre una fracción', '{ not not }', [UNIT], [[0.5], [1]]],
    [
      'round de un entero enorme',
      '{ 4503599627370497 add floor round 4503599627370497 sub }',
      [UNIT],
      [[0], [1]],
    ],
    [
      'atan que da -0 al subdesbordar',
      '{ 1 sub 1e-300 mul 1e300 atan 0 add 0 exch atan 180 div }',
      [UNIT],
      [[0], [1]],
    ],
    ['dos neg sobre un booleano', '{ 0 gt neg neg true eq }', [UNIT], [[1], [0]]],
    ['sin que da -0 al subdesbordar', '{ sin 0 add 0 atan }', [[-1e-300, -5e-324]], [[-5e-324]]],
    [
      'un producto que da -0 al subdesbordar',
      '{ 1e-200 mul 0 add 0 atan }',
      [[-1e-200, -1e-250]],
      [[-1e-200]],
    ],
    [
      'un producto de fracciones guardado y sumado a cero',
      '{ mul 0 add 0 atan }',
      [
        [-1e-200, -1e-250],
        [1e-250, 1e-200],
      ],
      [[-1e-200, 1e-200]],
    ],
  ])('%s', (_name, source, domain, inputs) => {
    expect(differences(source, domain.flat(), 3, inputs)).toEqual([]);
  });
});

describe('programas generados con una semilla fija', () => {
  const lots = Array.from({ length: LOTS }, (_, lot) => lot * PROGRAMS_PER_LOT);

  test.each(lots)(
    'dan bit a bit lo mismo que el intérprete tras la semilla %d',
    (base) => {
      const found: string[] = [];
      let compiled = 0;
      for (let seed = base + 1; seed <= base + PROGRAMS_PER_LOT; seed++) {
        const { source, domain, outputCount, batch } = generate(seed);
        try {
          for (const difference of differences(source, domain, outputCount, batch)) {
            found.push(`semilla ${seed}: ${source} en [${domain}] ${difference}`);
          }
          compiled += 1;
        } catch (error) {
          if (!(error instanceof UncompilableError)) throw error;
        }
      }
      expect(found.slice(0, 5)).toEqual([]);
      expect(compiled).toBeGreaterThan(PROGRAMS_PER_LOT / 2);
    },
    60_000,
  );
});

describe('el plazo de la página y la función compilada', () => {
  const program = `{ pop ${'sin '.repeat(20_000)}}`;

  test('consulta el reloj mientras compila y deja pasar el corte', () => {
    let checks = 0;
    const compile = (limit: number) =>
      compileCalculatorKernel(
        parseCalculatorProgram(encode(program)),
        Float64Array.of(0, 1),
        1,
        () => {
          checks += 1;
          if (checks > limit) throw new Error('plazo');
        },
      );
    compile(Number.POSITIVE_INFINITY);
    expect(checks).toBeGreaterThan(5);
    checks = 0;
    expect(() => compile(2)).toThrow('plazo');
  });

  test('da la página por incompleta si el plazo vence durante el último lote', () => {
    let now = 0;
    const slowRun = (memory: WebAssembly.Memory, reset: unknown, run: (count: number) => void) => ({
      exports: {
        memory,
        reset,
        run: (count: number) => {
          run(count);
          now = 1000;
        },
      },
    });
    const Instance = WebAssembly.Instance;
    let instances = 0;
    function SlowInstance(...parameters: ConstructorParameters<typeof Instance>) {
      const instance = new Instance(...parameters);
      const { memory, reset, run } = instance.exports;
      if (typeof run !== 'function' || !(memory instanceof WebAssembly.Memory)) return instance;
      instances += 1;
      return slowRun(memory, reset, (count) => run(count));
    }
    Reflect.set(WebAssembly, 'Instance', SlowInstance);
    try {
      const document = openPage(
        {
          content: '/S sh',
          resources: '<< /Shading << /S 5 0 R >> >>',
          objects: [
            [
              5,
              '<< /ShadingType 1 /ColorSpace /DeviceGray /Domain [0 100 0 100] /Function 6 0 R >>',
            ],
            [6, stream(program, '/FunctionType 4 /Domain [0 100 0 100] /Range [0 1]')],
          ],
        },
        { page: { maxMilliseconds: 50, now: () => now } },
      );
      const result = document.renderPage(0, 4);
      expect(instances).toBe(1);
      expect(result.completion).toEqual({ kind: 'partial', exhausted: 'time' });
    } finally {
      Reflect.set(WebAssembly, 'Instance', Instance);
    }
  });

  test('sigue dando el mismo resultado si el reloj no vence', () => {
    const instance = instantiateCalculatorKernel(
      compileCalculatorKernel(
        parseCalculatorProgram(encode('{ 2 mul }')),
        Float64Array.of(0, 1),
        1,
        () => {},
      ),
    );
    instance.records[0] = 0.5;
    instance.run(1);
    expect(instance.records[1]).toBe(1);
  });
});
