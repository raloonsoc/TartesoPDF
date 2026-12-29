import { describe, expect, test } from 'bun:test';
import { compileCalculatorKernel } from '../src/content/calculator-kernel.ts';
import { FLAGS_SHIFT, INSTRUCTION_WORDS } from '../src/content/calculator-plan.ts';
import { parseCalculatorProgram } from '../src/content/calculator-program.ts';
import { differences } from './calculator-differential.ts';

const CHECKED = 4;
const WIDE = [-1e308, 1e308, -1e308, 1e308];
const LARGE = [-1e100, 1e100, -1e100, 1e100];
const SMALL = [-2, 2, -2, 2];
const VALUES = [0, -0, 0.5, -1.5, 1.99, 2, 2.01, -40, 1e-200, 1e160, -1e200, 1e308];

function checkedOperations(source: string, domain: readonly number[], outputCount = 2): number {
  const program = parseCalculatorProgram(new TextEncoder().encode(source));
  const kernel = compileCalculatorKernel(program, Float64Array.from(domain), outputCount, () => {});
  const { instructions } = kernel.plan;
  let checked = 0;
  for (let at = 0; at < instructions.length; at += INSTRUCTION_WORDS) {
    if (((instructions[at] ?? 0) >>> FLAGS_SHIFT) & CHECKED) checked += 1;
  }
  return checked;
}

const points = VALUES.flatMap((x) => VALUES.map((y) => [x, y]));

describe('cotas que impone la condición de una rama', () => {
  const orbit = `{ 2 copy ${'2 copy dup mul exch dup mul add 4 lt { 2 copy mul 2 mul 3 index add 3 1 roll dup mul exch dup mul exch sub 3 index add exch } if '.repeat(40)} 4 2 roll pop pop }`;

  test('no comprueba si es finita una órbita que la condición mantiene acotada', () => {
    expect(checkedOperations(orbit, SMALL)).toBe(0);
    expect(differences(orbit, SMALL, 2, points)).toEqual([]);
  });

  test.each([
    ['una suma de cuadrados', '2 copy dup mul exch dup mul add 100 lt'],
    ['una resta', '2 copy dup mul exch dup mul neg sub 100 lt'],
    ['dos valores absolutos', '1 index abs 10 lt 1 index abs 10 lt and'],
    ['dos comparaciones negadas', '1 index abs 10 gt 1 index abs 10 gt or not'],
  ])('acota los factores a partir de %s', (_, condition) => {
    const body = (operations: string): string => `{ ${condition} { ${operations} } if }`;
    const bounded = body('mul dup mul dup mul 0');

    expect(checkedOperations(bounded, LARGE)).toBe(0);
    expect(checkedOperations('{ mul dup mul dup mul 0 }', LARGE)).toBeGreaterThan(0);
    expect(differences(bounded, LARGE, 2, points)).toEqual([]);
  });

  test('no se fía de una suma que pudo desbordarse', () => {
    const source = '{ 2 copy dup mul exch dup mul add 100 lt { mul 1 } if }';

    expect(checkedOperations(source, WIDE)).toBe(4);
    expect(differences(source, WIDE, 2, points)).toEqual([]);
  });

  test('acota la rama alternativa con la condición contraria', () => {
    const source = '{ 1 index abs 10 ge { pop pop 0 0 } { exch dup mul dup mul exch } ifelse }';

    expect(checkedOperations(source, WIDE)).toBe(0);
    expect(differences(source, WIDE, 2, points)).toEqual([]);
  });

  test('sigue comprobando fuera de la rama', () => {
    const source = '{ 1 index abs 10 lt { 1 add } if exch dup mul exch }';

    expect(checkedOperations(source, WIDE)).toBeGreaterThan(0);
    expect(differences(source, WIDE, 2, points)).toEqual([]);
  });

  test.each([
    [
      'una suma',
      '{ dup 100000000000000000.0 add 100000000000000000.0 ge { 0.125 add floor cvi 3 and 3 div } if }',
    ],
    [
      'una resta',
      '{ dup 100000000000000000.0 sub -100000000000000000.0 ge { 0.125 add floor cvi 3 and 3 div } if }',
    ],
  ])('tiene en cuenta lo que se pierde al redondear %s', (_, source) => {
    const inputs = [-1, -2, -7.5, -8, -9, -100, 0].map((x) => [x]);

    expect(differences(source, [-1000, 0], 1, inputs)).toEqual([]);
  });
});
