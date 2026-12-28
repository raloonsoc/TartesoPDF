import { describe, expect, test } from 'bun:test';
import {
  compileCalculatorKernel,
  instantiateCalculatorKernel,
} from '../src/content/calculator-kernel.ts';
import { Machine, Tag } from '../src/content/calculator-machine.ts';
import {
  type CalculatorProgram,
  parseCalculatorProgram,
} from '../src/content/calculator-program.ts';

const DOMAIN = Float64Array.of(0, 1000, 0, 1000);
const OUTPUTS = 3;
const POINTS = 1003;
const ROUNDS = 3000;

const STRAIGHT = [
  '{ cvi exch cvi',
  ...Array.from({ length: ROUNDS }, (_, round) => {
    const factor = `dup ${(round % 97) + 3} mul ${(round % 89) + 1} add`;
    return `${factor} 3 -1 roll ${round % 2 === 0 ? 'add 3617 mod' : 'xor 4095 and'}`;
  }),
  '2 copy add 4096 mod 4095 div 3 1 roll exch 4095 div exch 4095 div }',
].join(' ');

const WITH_CALLS = `{ ${'1.0001 mul 0.5 add dup sin 3 index add exch pop '.repeat(1500)} 1 index 7 mul }`;

const BRANCHED = `{ ${'dup 500 gt { 1 add } { 2 add } ifelse '.repeat(1500)} 1 index }`;

function program(source: string): CalculatorProgram {
  return parseCalculatorProgram(new TextEncoder().encode(source));
}

function mismatches(source: string, count: number): { lanes: number; wrong: number[] } {
  const parsed = program(source);
  const kernel = compileCalculatorKernel(parsed, DOMAIN, OUTPUTS, () => {});
  const instance = instantiateCalculatorKernel(kernel);
  const machine = new Machine();
  const stride = 2 + OUTPUTS;
  const points = Array.from(
    { length: count },
    (_, index) => [(index * 37) % 1001, ((index * 613) % 997) + 0.25] as const,
  );
  const wrong: number[] = [];
  for (let start = 0; start < count; start += kernel.batch) {
    const items = points.slice(start, start + kernel.batch);
    items.forEach((item, position) => {
      instance.records.set(item, position * stride);
    });
    instance.run(items.length);
    items.forEach(([x, y], position) => {
      machine.reset();
      machine.push(x, Tag.real);
      machine.push(y, Tag.real);
      machine.run(parsed);
      for (let output = OUTPUTS - 1; output >= 0; output--) {
        const actual = instance.records[position * stride + 2 + output];
        if (!Object.is(actual, machine.pop())) wrong.push(start + position);
      }
    });
  }
  return { lanes: kernel.lanes, wrong };
}

describe('varios píxeles intercalados en una función larga', () => {
  test.each([
    ['de enteros', STRAIGHT],
    ['con llamadas a seno', WITH_CALLS],
  ])('da en cada píxel el color del intérprete, en una línea recta %s', (_name, source) => {
    const { lanes, wrong } = mismatches(source, POINTS);

    expect(lanes).toBeGreaterThan(1);
    expect(wrong).toEqual([]);
  });

  test.each([1, 2, 3, 5])('acepta un lote de %d puntos', (count) => {
    expect(mismatches(STRAIGHT, count).wrong).toEqual([]);
  });

  test('evalúa de uno en uno un programa con ramas', () => {
    const { lanes, wrong } = mismatches(BRANCHED, 50);

    expect(lanes).toBe(1);
    expect(wrong).toEqual([]);
  });

  test('evalúa de uno en uno un programa corto', () => {
    expect(mismatches('{ add dup dup }', 5)).toEqual({ lanes: 1, wrong: [] });
  });
});
