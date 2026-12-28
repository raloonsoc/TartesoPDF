import { describe, expect, test } from 'bun:test';
import { UncompilableError } from '../src/content/calculator-graph.ts';
import {
  compileCalculatorKernel,
  instantiateCalculatorKernel,
} from '../src/content/calculator-kernel.ts';
import { Machine, Tag } from '../src/content/calculator-machine.ts';
import { parseCalculatorProgram } from '../src/content/calculator-program.ts';

const SEED = 20_261_227;
const PROGRAMS = 2000;
const EVALUATIONS = 24;
const INPUTS = 3;
const OUTPUTS = 6;
const LIMIT = 1e308;
const DOMAIN = Float64Array.of(-LIMIT, LIMIT, -10, 10, 0, 1000);

const EXTREMES = [
  '0',
  '-0.0',
  '1',
  '-1',
  '2',
  '3',
  '0.5',
  '-0.5',
  '-2.5',
  '31',
  '32',
  '-32',
  '255',
  '4095',
  '3617',
  '46341',
  '65536',
  '2147483647',
  '-2147483648',
  '-2147483647',
  '4294967296',
  '9007199254740993.0',
  '1e19',
  '-1e19',
  '1e154',
  '1e300',
  '-1.7e308',
  '5e-324',
  '360',
  '90',
  '-180',
];

const BINARY = [
  'add',
  'sub',
  'mul',
  'div',
  'idiv',
  'mod',
  'bitshift',
  'and',
  'or',
  'xor',
  'atan',
  'exp',
  'eq',
  'ne',
  'lt',
  'le',
  'gt',
  'ge',
];

const UNARY = [
  'abs',
  'neg',
  'ceiling',
  'floor',
  'round',
  'truncate',
  'sqrt',
  'sin',
  'cos',
  'ln',
  'log',
  'cvi',
  'cvr',
  'not',
];

type Random = (limit: number) => number;

function randomSource(seed: number): Random {
  let state = seed >>> 0 || 1;
  return (limit) => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state % limit;
  };
}

function pick(random: Random, values: readonly string[]): string {
  return values[random(values.length)] ?? '0';
}

function literal(random: Random): string {
  const choice = random(6);
  if (choice === 0) return String(random(2001) - 1000);
  if (choice === 1) return ((random(200_001) - 100_000) / 64).toFixed(6);
  if (choice === 2) return pick(random, ['true', 'false']);
  return pick(random, EXTREMES);
}

function block(random: Random, depth: number, length: number, nesting: number): [string, number] {
  const tokens: string[] = [];
  let height = depth;
  for (let step = 0; step < length; step++) {
    const choice = random(20);
    if (choice < 4 || height === 0) {
      tokens.push(literal(random));
      height += 1;
    } else if (choice < 8) {
      tokens.push(pick(random, BINARY));
      height = Math.max(height - 1, 1);
    } else if (choice < 11) {
      tokens.push(pick(random, UNARY));
    } else if (choice === 11) {
      tokens.push('dup');
      height += 1;
    } else if (choice === 12) {
      tokens.push('exch');
    } else if (choice === 13) {
      const count = random(4);
      tokens.push(`${count} copy`);
      height += Math.min(count, height);
    } else if (choice === 14) {
      tokens.push(`${random(height + 2)} index`);
      height += 1;
    } else if (choice === 15) {
      tokens.push(`${random(height + 2)} ${random(9) - 4} roll`);
    } else if (choice === 16) {
      tokens.push('pop');
      height -= 1;
    } else if (nesting < 3) {
      const [code, next] = conditional(random, height, nesting);
      tokens.push(code);
      height = next;
    }
  }
  return [tokens.join(' '), height];
}

function level(body: string, from: number, to: number): string {
  const fill = from < to ? ' 7'.repeat(to - from) : ' pop'.repeat(from - to);
  return `${body}${fill}`;
}

function conditional(random: Random, height: number, nesting: number): [string, number] {
  const condition = `dup ${literal(random)} ${pick(random, ['eq', 'ne', 'lt', 'le', 'gt', 'ge'])}`;
  const [first, firstHeight] = block(random, height, random(8), nesting + 1);
  const balanced = random(16) === 0 ? firstHeight : height;
  if (random(2) === 0) {
    return [`${condition} { ${level(first, firstHeight, balanced)} } if`, balanced];
  }
  const [second, secondHeight] = block(random, height, random(8), nesting + 1);
  const code = `${condition} { ${level(first, firstHeight, balanced)} } { ${level(second, secondHeight, balanced)} } ifelse`;
  return [code, balanced];
}

function inputValue(random: Random, index: number): number {
  const low = DOMAIN[2 * index] ?? 0;
  const high = DOMAIN[2 * index + 1] ?? 0;
  const special = [0, -0, 1, -1, 0.5, low, high, 2147483647, -2147483648, 3e9, 1e154];
  const choice = random(3);
  let value = (random(200_001) - 100_000) / 128;
  if (choice === 0) value = special[random(special.length)] ?? 0;
  else if (choice === 1) value = random(1000);
  return Math.min(Math.max(value, low), high);
}

function interpret(source: string, inputs: ArrayLike<number>): number[] {
  const machine = new Machine();
  machine.reset();
  for (let index = 0; index < INPUTS; index++) machine.push(inputs[index] ?? 0, Tag.real);
  machine.run(parseCalculatorProgram(new TextEncoder().encode(source)));
  const outputs: number[] = [];
  for (let index = OUTPUTS - 1; index >= 0; index--) outputs[index] = machine.pop();
  return outputs;
}

function compiledRunner(source: string) {
  const program = parseCalculatorProgram(new TextEncoder().encode(source));
  const kernel = compileCalculatorKernel(program, DOMAIN, OUTPUTS, () => {});
  const instance = instantiateCalculatorKernel(kernel);
  return (batch: readonly number[][]): number[][] => {
    const results: number[][] = [];
    for (let start = 0; start < batch.length; start += kernel.batch) {
      const items = batch.slice(start, start + kernel.batch);
      items.forEach((item, position) => {
        instance.records.set(item, position * (INPUTS + OUTPUTS));
      });
      instance.run(items.length);
      items.forEach((_, position) => {
        const first = position * (INPUTS + OUTPUTS) + INPUTS;
        results.push([...instance.records.subarray(first, first + OUTPUTS)]);
      });
    }
    return results;
  };
}

function compare(source: string, random: Random): void {
  const run = compiledRunner(source);
  const batch = Array.from({ length: EVALUATIONS }, () =>
    Array.from({ length: INPUTS }, (_, index) => inputValue(random, index)),
  );
  const results = run(batch);
  batch.forEach((inputs, position) => {
    const expected = interpret(source, inputs);
    if (expected.every((value, index) => Object.is(value, results[position]?.[index]))) return;
    expect({ source, inputs, outputs: results[position] }).toEqual({
      source,
      inputs,
      outputs: expected,
    });
  });
}

describe('función PostScript compilada', () => {
  test('coincide con la interpretada en muchas funciones generadas al azar', () => {
    const random = randomSource(SEED);
    let compiled = 0;
    for (let number = 0; number < PROGRAMS; number++) {
      const [body] = block(random, INPUTS, 3 + random(40), 0);
      try {
        compare(`{ ${body} }`, random);
        compiled += 1;
      } catch (error) {
        if (!(error instanceof UncompilableError)) throw error;
      }
    }
    expect(compiled).toBeGreaterThan(PROGRAMS / 2);
  }, 180_000);

  test.each([
    '{ 3 index 3 index mod 3 index 3 index idiv }',
    '{ 1 index cvi 1 index cvi mod 1 index cvi 1 index cvi idiv 2 index cvi -1 mod }',
    '{ 2 index cvi dup mul 3617 mod dup 4095 and 1 index -3 bitshift 1 index 40 bitshift }',
    '{ 2 index cvi 1 index cvi bitshift 2 index not 2 index 1e19 mul not }',
    '{ 2 index -1 mul 0 atan 2 index 0 -0.0 atan 2 index 0 div 2 index -1 exp }',
    '{ 2 index ln 2 index sqrt 2 index log 2 index 1e308 mul dup sub }',
    '{ pop pop 0.0 mul 0 atan 1 2 3 4 5 }',
    '{ 2 copy lt { 1 index } { dup } ifelse 3 1 roll gt { true } { 1 } ifelse }',
    '{ exch pop exch pop 4 copy 255 index 0 copy }',
    `{ ${'dup '.repeat(300)}add add }`,
  ])('coincide en %s', (source) => {
    compare(source, randomSource(SEED));
  });

  test('parte los programas enormes en varias funciones sin cambiar el resultado', () => {
    const random = randomSource(SEED);
    const rounds: string[] = [];
    for (let round = 0; round < 6000; round++) {
      rounds.push(
        `dup dup mul ${random(4000)} add 3 -1 roll add 3617 mod`,
        round % 7 === 0 ? `dup 1800 lt { exch ${random(9)} add exch } if` : '',
      );
    }
    compare(`{ cvi exch cvi 2 -1 roll ${rounds.join(' ')} 3 -1 roll pop }`, random);
  });

  test('parte un programa con muchas cadenas sin que ninguna función sea demasiado grande', () => {
    const chains = 'dup 50 lt { 1.5 add } if dup 50 lt { 1.5 add } if exch '.repeat(3000);
    compare(`{ ${chains} }`, randomSource(SEED));
  });

  test.each([
    '{ 0 gt { 1 2 } { 3 } ifelse }',
    '{ cvi copy }',
    '{ 0 gt { true } { 1 } ifelse not }',
  ])('no compila lo que no puede demostrar: %s', (source) => {
    const program = parseCalculatorProgram(new TextEncoder().encode(source));
    expect(() => compileCalculatorKernel(program, DOMAIN, OUTPUTS, () => {})).toThrow(
      UncompilableError,
    );
  });
});

describe('salida temprana de condiciones que no pueden volver a cumplirse', () => {
  const steps = (count: number, extra: (round: number) => string): string =>
    Array.from(
      { length: count },
      (_, round) =>
        `2 copy dup mul exch dup mul add 4 lt { 2 copy mul 2 mul 3 1 roll dup mul exch dup mul exch sub 4 index add exch 3 index add 3 -1 roll 1 add 3 1 roll } if ${extra(round)}`,
    ).join(' ');

  test.each([
    ['solo iteraciones', steps(40, () => '')],
    [
      'dos cadenas de salidas',
      `${steps(20, () => '')} 3 -1 roll 1 add 3 1 roll ${steps(20, () => '')}`,
    ],
    ['iteraciones partidas en trozos', steps(1200, () => '')],
    [
      'con otras condiciones intercaladas',
      steps(60, (round) =>
        round % 9 === 4 ? '2 copy mul 31234 mul sin 0.5 gt { exch pop 100 exch } if' : '',
      ),
    ],
    ['que se usan después', steps(30, (round) => (round === 7 ? '2 index 1 add pop' : ''))],
  ])('coincide con la interpretada: %s', (_, body) => {
    const source = `{ 0 0 0 ${body} 3 index 7 index add 0 0 }`;
    compare(`{ 3 -1 roll pop ${source.slice(1)}`, randomSource(SEED));
  });
});

test('el módulo compilado se puede clonar para instanciarlo en otro worker', () => {
  const program = parseCalculatorProgram(new TextEncoder().encode('{ 2 mul exch pop exch pop }'));
  const instance = instantiateCalculatorKernel(
    structuredClone(compileCalculatorKernel(program, DOMAIN, 1, () => {})),
  );
  instance.records.set([1, 2, 21]);
  instance.run(1);
  expect(instance.records[INPUTS]).toBe(42);
});
