import { describe, expect, spyOn, test } from 'bun:test';
import { compileFunction } from '../src/content/pdf-function.ts';
import { CosDocument } from '../src/cos/document.ts';
import { buildContentPage } from './content-fixtures.ts';
import { renderSpec } from './page-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();

function compileCalculator(program: string, inputs: number, outputs: number, limit = 1000) {
  const domain = Array.from({ length: inputs }, () => `${-limit} ${limit}`).join(' ');
  const range = Array.from({ length: outputs }, () => `${-limit} ${limit}`).join(' ');
  return compileDictionary(`/FunctionType 4 /Domain [${domain}] /Range [${range}]`, program);
}

function compileDictionary(dictionary: string, program: string) {
  const { document, page } = buildContentPage({
    resources: '<< /F 10 0 R >>',
    extraObjects: [[10, { dictionary, data: encoder.encode(program) }]],
  });
  const entry = page.resources?.entries.get('F');
  if (entry === undefined) throw new Error('Falta la función de la prueba');
  return compileFunction(document, entry);
}

function run(program: string, inputs: readonly number[], outputCount = 1): number[] {
  const compiled = compileCalculator(program, Math.max(inputs.length, 1), outputCount);
  const outputs = new Float64Array(outputCount);
  compiled.evaluate(Float64Array.from(inputs), outputs, 0);
  return [...outputs];
}

describe('función PDF de tipo 4', () => {
  test.each([
    ['{ 3 add }', [2], 5],
    ['{ 3 sub }', [2], -1],
    ['{ 3 mul }', [2], 6],
    ['{ 4 div }', [2], 0.5],
    ['{ pop 7 2 idiv }', [0], 3],
    ['{ pop -7 2 idiv }', [0], -3],
    ['{ pop -7 3 mod }', [0], -1],
    ['{ neg }', [2], -2],
    ['{ abs }', [-2.5], 2.5],
    ['{ ceiling }', [-4.5], -4],
    ['{ floor }', [-4.5], -5],
    ['{ round }', [-4.5], -4],
    ['{ round }', [4.5], 5],
    ['{ truncate }', [-4.5], -4],
    ['{ sqrt }', [9], 3],
    ['{ pop 2 8 exp }', [0], 256],
    ['{ log }', [100], 2],
    ['{ ln }', [1], 0],
    ['{ sin }', [90], 1],
    ['{ cos }', [180], -1],
    ['{ pop 1 0 atan }', [0], 90],
    ['{ pop -100 0 atan }', [0], 270],
    ['{ pop 4 4 atan }', [0], 45],
    ['{ cvi }', [-3.9], -3],
    ['{ cvr 2 div }', [5], 2.5],
    ['{ pop 6 3 and }', [0], 2],
    ['{ pop 6 3 or }', [0], 7],
    ['{ pop 6 3 xor }', [0], 5],
    ['{ pop 5 not }', [0], -6],
    ['{ pop 1 3 bitshift }', [0], 8],
    ['{ pop 16 -3 bitshift }', [0], 2],
    ['{ pop true false or { 1 } { 2 } ifelse }', [0], 1],
    ['{ pop true not { 1 } { 2 } ifelse }', [0], 2],
    ['{ dup 2 eq { pop 10 } if }', [2], 10],
    ['{ dup 2 ne { pop 10 } if }', [2], 2],
    ['{ dup 2 ge { pop 1 } { pop 0 } ifelse }', [2], 1],
    ['{ dup 2 gt { pop 1 } { pop 0 } ifelse }', [2], 0],
    ['{ dup 2 le { pop 1 } { pop 0 } ifelse }', [3], 0],
    ['{ dup 2 lt { pop 1 } { pop 0 } ifelse }', [1], 1],
    ['{ dup 0 gt { dup 5 gt { pop 2 } { pop 1 } ifelse } { pop 0 } ifelse }', [7], 2],
    ['% comentario\n{ 1.5e1 add } % otro', [1], 16],
  ] as const)('%s con %j da %d', (program, inputs, expected) => {
    expect(run(program, inputs)[0]).toBeCloseTo(expected, 9);
  });

  test.each([
    ['{ dup }', [1], [1, 1]],
    ['{ exch }', [1, 2], [2, 1]],
    ['{ 2 copy pop pop }', [1, 2], [1, 2]],
    ['{ 1 index exch pop exch pop }', [1, 2], [1]],
    ['{ 3 1 roll }', [1, 2, 3], [3, 1, 2]],
    ['{ 3 -1 roll }', [1, 2, 3], [2, 3, 1]],
    ['{ 2 copy }', [1, 2], [1, 2, 1, 2]],
  ] as const)('las operaciones de pila de %s con %j dejan %j', (program, inputs, expected) => {
    expect(run(program, inputs, expected.length)).toEqual([...expected]);
  });

  test('distingue enteros de reales en las operaciones de bits', () => {
    expect(run('{ pop 6 3 and }', [0])).toEqual([2]);
    expect(run('{ 3 and }', [6.9])).toEqual([2]);
    expect(run('{ pop 6.9 3.2 or }', [0])).toEqual([7]);
    expect(run('{ 2.5 add 1 and }', [0.6])).toEqual([1]);
    expect(run('{ not }', [5.7])).toEqual([-6]);
    expect(run('{ 1.9 bitshift }', [3.5])).toEqual([6]);
    expect(run('{ pop 2 3 add 1 and }', [0])).toEqual([1]);
    expect(run('{ pop true true and { 1 } { 0 } ifelse }', [0])).toEqual([1]);
  });

  test('recorta las entradas a /Domain y los resultados a /Range', () => {
    const compiled = compileDictionary(
      '/FunctionType 4 /Domain [0 1] /Range [0.25 0.75]',
      '{ 2 mul }',
    );
    const outputs = new Float64Array(1);
    compiled.evaluate(Float64Array.of(9), outputs, 0);
    expect(outputs[0]).toBe(0.75);
    compiled.evaluate(Float64Array.of(-9), outputs, 0);
    expect(outputs[0]).toBe(0.25);
    compiled.evaluate(Float64Array.of(0.3), outputs, 0);
    expect(outputs[0]).toBeCloseTo(0.6, 12);
  });

  test('evalúa un programa de 300 000 operadores', () => {
    const program = `{ ${'1 add '.repeat(150_000)} }`;
    const compiled = compileCalculator(program, 1, 1, 1_000_000);
    const outputs = new Float64Array(1);
    compiled.evaluate(Float64Array.of(1), outputs, 0);
    expect(outputs[0]).toBe(150_001);
  });

  test.each([
    ['vacío', ''],
    ['sin llaves', '1 add'],
    ['truncado', '{ 1 add'],
    ['con una llave de más', '{ 1 add } }'],
    ['con un operador desconocido', '{ for }'],
    ['con un bloque suelto', '{ { 1 } }'],
    ['con if sin bloque', '{ true if }'],
    ['con demasiadas llaves', `${'{ true '.repeat(100)}${'} if '.repeat(100)}`],
    ['demasiado largo', `{ ${'0 pop '.repeat(1_100_000)} }`],
  ])('rechaza un programa %s', (_name, program) => {
    expect(() => compileCalculator(program, 1, 1)).toThrow(/tipo 4/);
  });

  test('por decisión, un error de ejecución se tolera: la pila vacía o llena no tumba la función', () => {
    expect(run('{ pop pop pop add }', [1])).toEqual([0]);
    expect(run(`{ ${'dup '.repeat(5000)} }`, [1])).toEqual([1]);
    expect(run('{ 1000000000 copy 2000000000 index 5 1000000000 roll }', [1])).toHaveLength(1);
    expect(run('{ 0 div }', [1])).toEqual([0]);
  });

  test('exige que sea un stream con /Domain y /Range', () => {
    expect(() => compileDictionary('/FunctionType 4 /Domain [0 1]', '{ }')).toThrow(/Range/);
  });
});

test('una función de empalme admite 1500 tramos y encuentra el de cada valor', () => {
  const count = 1500;
  const children = Array.from(
    { length: count },
    (_, index) =>
      `<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [${2 * index}] /C1 [${2 * index + 1}] >>`,
  ).join(' ');
  const bounds = Array.from({ length: count - 1 }, (_, index) => index + 1).join(' ');
  const compiled = compileDictionary(
    `/FunctionType 3 /Domain [0 ${count}] /Functions [${children}] /Bounds [${bounds}] /Encode [${'0 1 '.repeat(count)}]`,
    '',
  );
  const outputs = new Float64Array(1);
  for (const [x, expected] of [
    [0, 0],
    [0.5, 0.5],
    [0.999999, 0.999999],
    [1, 2],
    [749.25, 1498.25],
    [1023, 2046],
    [1499.5, 2998.5],
    [1500, 2999],
  ] as const) {
    compiled.evaluate(Float64Array.of(x), outputs, 0);
    expect(outputs[0]).toBeCloseTo(expected, 9);
  }
});

function compileShared(
  objects: readonly (readonly [number, PdfFixture])[],
  root: number,
): ReturnType<typeof compileFunction> {
  const { document, page } = buildContentPage({
    resources: `<< /F ${root} 0 R >>`,
    extraObjects: objects,
  });
  const entry = page.resources?.entries.get('F');
  if (entry === undefined) throw new Error('Falta la función de la prueba');
  return compileFunction(document, entry);
}

function calculatorObject(program: string): PdfFixture {
  return {
    dictionary: '/FunctionType 4 /Domain [0 100] /Range [0 1000]',
    data: encoder.encode(program),
  };
}

function stitching(references: readonly number[]): string {
  const bounds = references.slice(1).map((_, index) => index + 1);
  return `<< /FunctionType 3 /Domain [0 ${references.length}] /Bounds [${bounds.join(' ')}] /Encode [${'0 1 '.repeat(references.length)}] /Functions [${references.map((number) => `${number} 0 R`).join(' ')}] >>`;
}

describe('funciones compartidas', () => {
  test('una referencia repetida se compila una sola vez', () => {
    const reads = spyOn(CosDocument.prototype, 'readStream');
    try {
      const compiled = compileShared(
        [
          [10, stitching(new Array<number>(500).fill(11))],
          [11, calculatorObject('{ 2 mul }')],
        ],
        10,
      );
      const outputs = new Float64Array(1);
      compiled.evaluate(Float64Array.of(7.5), outputs, 0);

      expect(outputs[0]).toBe(1);
      expect(reads.mock.calls.length).toBe(1);
    } finally {
      reads.mockRestore();
    }
  });

  test('la misma función anidada o repetida en un array no se pisa', () => {
    const inner = stitching([12, 12]);
    const compiled = compileShared(
      [
        [10, '[11 0 R 11 0 R]'],
        [11, stitching([13, 13])],
        [12, calculatorObject('{ 10 mul }')],
        [13, inner],
      ],
      10,
    );
    const outputs = new Float64Array(2);
    compiled.evaluate(Float64Array.of(1.75), outputs, 0);

    expect([...outputs]).toEqual([7.5, 7.5]);
  });

  test.each([
    ['instrucciones', `{ ${'0 pop '.repeat(400_000)} }`],
    ['bytes', `{ ${' '.repeat(7 * 1024 * 1024)} }`],
  ])('limita las %s acumuladas de todas las funciones de una compilación', (_name, program) => {
    const references = [11, 12, 13, 14, 15];
    const objects: (readonly [number, PdfFixture])[] = references.map((number) => [
      number,
      calculatorObject(program),
    ]);

    expect(() => compileShared([[10, stitching(references)], ...objects], 10)).toThrow(/acumulad/);
  });

  test('una función reutilizada no permite superar la anidación máxima', () => {
    const references = Array.from({ length: 40 }, (_, index) => 20 + index);
    const objects: (readonly [number, PdfFixture])[] = references.map((number, index) => [
      number,
      stitching([index === 0 ? 11 : number - 1]),
    ]);

    expect(() =>
      compileShared([[10, stitching(references)], [11, calculatorObject('{ }')], ...objects], 10),
    ).toThrow(/anidación/);
  });
});

describe('función muestreada de orden 3', () => {
  function cubic(sizes: readonly number[], samples: readonly number[], inputs: readonly number[]) {
    const domain = sizes.map(() => '0 1').join(' ');
    const { document, page } = buildContentPage({
      resources: '<< /F 10 0 R >>',
      extraObjects: [
        [
          10,
          {
            dictionary: `/FunctionType 0 /Order 3 /Domain [${domain}] /Range [0 1] /Size [${sizes.join(' ')}] /BitsPerSample 8`,
            data: Uint8Array.from(samples, (sample) => sample * 255),
          },
        ],
      ],
    });
    const entry = page.resources?.entries.get('F');
    if (entry === undefined) throw new Error('Falta la función de la prueba');
    const outputs = new Float64Array(1);
    compileFunction(document, entry).evaluate(Float64Array.from(inputs), outputs, 0);
    return outputs[0];
  }

  const PEAK = [0, 1, 0, 0];

  test.each([
    ['en el tramo central', 1 / 2, 0.5625],
    ['en el primer tramo sigue la parábola de las tres primeras muestras', 1 / 6, 0.75],
    ['pasa por una muestra', 1 / 3, 1],
    ['pasa por la última muestra', 1, 0],
  ])('%s', (_, input, expected) => {
    expect(cubic([4], PEAK, [input])).toBeCloseTo(expected, 12);
  });

  test('en el último tramo, con la muestra distinta al principio de él', () => {
    expect(cubic([4], [0, 0, 1, 0], [5 / 6])).toBeCloseTo(0.75, 12);
  });

  test.each([
    [2, [0, 1], 0.25, 0.25],
    [3, [0, 1, 0], 0.25, 0.5],
  ])('con %d muestras interpola linealmente', (size, samples, input, expected) => {
    expect(cubic([size], samples, [input])).toBeCloseTo(expected, 12);
  });

  test('recorta a /Range lo que el spline sobrepasa', () => {
    expect(cubic([4], [0, 1, 1, 0], [1 / 2])).toBe(1);
  });

  test('con dos entradas es cúbica en las dos', () => {
    const samples = PEAK.flatMap((second) => PEAK.map((first) => first * second));
    expect(cubic([4, 4], samples, [1 / 2, 1 / 2])).toBeCloseTo(0.5625 ** 2, 12);
  });

  test('es lineal solo en la dimensión con menos de cuatro muestras', () => {
    const samples = [0, 1, 0].flatMap((second) => PEAK.map((first) => first * second));
    expect(cubic([4, 3], samples, [1 / 2, 1 / 4])).toBeCloseTo(0.5625 / 2, 12);
  });

  test('con demasiadas entradas cúbicas para el tope de muestras interpola linealmente', () => {
    const sizes = [4, 4, 4, 4, 4];
    const samples = Array.from({ length: 4 ** 5 }, (_, index) => (index % 4 === 1 ? 1 : 0));
    expect(cubic(sizes, samples, [1 / 2, 0, 0, 0, 0])).toBeCloseTo(0.5, 12);
  });
});

test('avisa una sola vez cuando una función de orden 3 pasa a lineal por el tope de muestras', () => {
  const inputs = [0, 1, 2, 3, 4];
  const fn = {
    dictionary: `/FunctionType 0 /Order 3 /Domain [${inputs.map(() => '0 1').join(' ')}] /Range [0 1] /Size [${inputs.map(() => 4).join(' ')}] /BitsPerSample 8`,
    data: new Uint8Array(4 ** inputs.length),
  };
  const space = '[/DeviceN [/a /b /c /d /e] /DeviceGray 10 0 R]';
  const paint = '/A cs 0 0 0 0 0 scn 0 0 10 10 re f /B cs 0 0 0 0 0 scn 0 0 10 10 re f';
  const { problems } = renderSpec({
    content: paint,
    resources: `<< /ColorSpace << /A ${space} /B ${space} >> >>`,
    objects: [[10, fn]],
  });
  expect(problems).toEqual([
    'La función muestreada de orden 3 supera el tope de 256 muestras por evaluación: se interpola linealmente',
  ]);
});

describe('función exponencial', () => {
  function evaluate(dictionary: string, input: number): number {
    const compiled = compileDictionary(dictionary, '');
    const outputs = new Float64Array(1);
    compiled.evaluate(Float64Array.of(input), outputs, 0);
    return outputs[0] ?? Number.NaN;
  }

  test('eleva la entrada a /N sin normalizarla por un /Domain mayor que 1', () => {
    const linear = '/FunctionType 2 /Domain [0 3] /C0 [0.1] /C1 [0.3] /N 1';
    expect(evaluate(linear, 1)).toBeCloseTo(0.3, 12);
    expect(evaluate(linear, 0.5)).toBeCloseTo(0.2, 12);
    expect(evaluate(linear, 2)).toBeCloseTo(0.5, 12);
    expect(evaluate('/FunctionType 2 /Domain [0 3] /C1 [0.1] /N 2', 3)).toBeCloseTo(0.9, 12);
  });

  test('recorta la entrada a /Domain antes de elevarla', () => {
    const shifted = '/FunctionType 2 /Domain [0.5 2] /C0 [0.1] /C1 [0.3] /N 1';
    expect(evaluate(shifted, 0)).toBeCloseTo(0.2, 12);
    expect(evaluate(shifted, 9)).toBeCloseTo(0.5, 12);
  });

  test('no devuelve NaN con un /Domain que /N no admite ni con una potencia desbordada', () => {
    expect(evaluate('/FunctionType 2 /Domain [-1 1] /C0 [0.25] /N 0.5', -1)).toBe(0.25);
    const overflowing = '/FunctionType 2 /Domain [0 1000000000] /C0 [0.25] /C1 [0.25] /N 100';
    expect(evaluate(overflowing, 1_000_000_000)).toBe(0.25);
  });

  test('admite /N nulo, y negativo si /Domain no contiene el cero', () => {
    const inverse = '/FunctionType 2 /C0 [0.1] /C1 [0.5] /N -1';
    expect(evaluate(`${inverse} /Domain [1 2]`, 2)).toBeCloseTo(0.3, 12);
    expect(evaluate(`${inverse} /Domain [-2 -1]`, -2)).toBeCloseTo(-0.1, 12);
    expect(evaluate('/FunctionType 2 /Domain [0 1] /C0 [0.1] /C1 [0.3] /N 0', 0)).toBeCloseTo(
      0.3,
      12,
    );
    expect(() => evaluate(`${inverse} /Domain [0 1]`, 1)).toThrow('/N');
  });
});
