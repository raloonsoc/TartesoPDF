import { describe, expect, test } from 'bun:test';
import { parseCalculatorProgram } from '../src/content/calculator-program.ts';
import { calculatorSteepness } from '../src/content/calculator-steepness.ts';
import { compileFunction } from '../src/content/pdf-function.ts';
import { CosDocument } from '../src/cos/document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import { stream } from './page-fixtures.ts';

const POINTS = 5000;

function compiled(fn: PdfFixture) {
  const document = CosDocument.open(
    buildClassicPdf(
      new Map([
        [1, '<< /Type /Catalog >>'],
        [2, fn],
      ]),
      '/Root 1 0 R',
    ),
  );
  return compileFunction(document, { kind: 'reference', objectNumber: 2, generation: 0 });
}

function steepestStep(fn: ReturnType<typeof compiled>): number {
  const before = new Float64Array(fn.outputCount);
  const after = new Float64Array(fn.outputCount);
  fn.evaluate(Float64Array.of(0), before, 0);
  let steepest = 0;
  for (let point = 1; point <= POINTS; point++) {
    fn.evaluate(Float64Array.of(point / POINTS), after, 0);
    for (const [index, value] of after.entries()) {
      steepest = Math.max(steepest, Math.abs(value - (before[index] ?? 0)) * POINTS);
    }
    before.set(after);
  }
  return steepest;
}

function calculator(source: string): PdfFixture {
  return stream(source, '/FunctionType 4 /Domain [0 1] /Range [-100 100]');
}

describe('la pendiente declarada cubre la real', () => {
  test.each([
    ['suma y producto', '{ dup 0.5 mul 0.5 add mul }'],
    ['cubo de una resta', '{ 0.4 sub 3 mul dup dup mul mul }'],
    ['división', '{ dup 2 add div }'],
    ['división por un negativo', '{ 1 exch 3 sub div }'],
    ['raíz lejos de cero', '{ 0.25 add sqrt }'],
    ['valor absoluto', '{ 0.5 sub abs neg }'],
    ['potencia', '{ 2.4 exp }'],
    ['seno y coseno', '{ 720 mul dup sin exch cos mul }'],
    ['pila revuelta', '{ dup 3 mul 7 3 1 roll 2 copy add 2 index mul 4 1 roll pop pop pop }'],
  ])('%s', (_name, source) => {
    const fn = compiled(calculator(source));
    const steepness = fn.steepness?.() ?? 0;

    expect(steepness).toBeGreaterThanOrEqual(steepestStep(fn) * (1 - 1e-6));
    expect(steepness).toBeLessThan(steepestStep(fn) * 20);
  });

  test('en una exponencial y en una muestreada', () => {
    const exponential = compiled('<< /FunctionType 2 /Domain [0 1] /C0 [1 0] /C1 [0 0.5] /N 3 >>');
    const sampled = compiled({
      dictionary: '/FunctionType 0 /Domain [0 1] /Range [0 1] /Size [4] /BitsPerSample 8',
      data: Uint8Array.of(0, 255, 100, 90),
    });

    expect(exponential.steepness?.()).toBe(3);
    expect(sampled.steepness?.()).toBeCloseTo(3, 9);
  });
});

test.each([
  '{ 0.3 lt { 0 } { 1 } ifelse }',
  '{ 8 mul floor 8 div }',
  '{ sqrt }',
  '{ 1 exch div }',
  '{ 0.5 exp }',
  '{ 0.5 sub 3 exp }',
  '{ 10 mul cvi }',
  '{ 0 1 atan }',
  '{ dup 1 roll }',
  '{ pop pop }',
])('%s no declara pendiente', (source) => {
  const program = parseCalculatorProgram(new TextEncoder().encode(source));

  expect(calculatorSteepness(program, Float64Array.of(0, 1), 1)).toBeUndefined();
});
