import {
  compileCalculatorKernel,
  instantiateCalculatorKernel,
} from '../src/content/calculator-kernel.ts';
import { Machine, Tag } from '../src/content/calculator-machine.ts';
import { parseCalculatorProgram } from '../src/content/calculator-program.ts';
import { clamp } from '../src/content/function-values.ts';

export function differences(
  source: string,
  domain: readonly number[],
  outputCount: number,
  batch: readonly (readonly number[])[],
): string[] {
  const program = parseCalculatorProgram(new TextEncoder().encode(source));
  const inputCount = domain.length / 2;
  const kernel = compileCalculatorKernel(program, Float64Array.from(domain), outputCount, () => {});
  const instance = instantiateCalculatorKernel(kernel);
  const stride = inputCount + outputCount;
  const clamped = batch.map((inputs) =>
    Array.from({ length: inputCount }, (_, index) =>
      clamp(inputs[index] ?? 0, domain[2 * index] ?? 0, domain[2 * index + 1] ?? 0),
    ),
  );
  const machine = new Machine();
  const found: string[] = [];
  for (let start = 0; start < clamped.length; start += kernel.batch) {
    const items = clamped.slice(start, start + kernel.batch);
    items.forEach((item, position) => {
      instance.records.set(item, position * stride);
    });
    instance.run(items.length);
    items.forEach((item, position) => {
      machine.reset();
      for (const value of item) machine.push(value, Tag.real);
      machine.run(program);
      const expected: number[] = [];
      for (let index = outputCount - 1; index >= 0; index--) expected[index] = machine.pop();
      const first = position * stride + inputCount;
      const actual = Array.from(instance.records.subarray(first, first + outputCount));
      if (expected.every((value, index) => Object.is(value, actual[index]))) return;
      found.push(`[${item.map(shown)}] da [${actual.map(shown)}] y no [${expected.map(shown)}]`);
    });
  }
  return found;
}

function shown(value: number): string {
  return Object.is(value, -0) ? '-0' : String(value);
}

const LITERALS = [
  '0',
  '-0.0',
  '1',
  '-1',
  '0.5',
  '-0.5',
  '-1.5',
  '2.5',
  '360',
  '4.9e-324',
  '-4.9e-324',
  '1e-200',
  '-1e-300',
  '1e300',
  '2147483647',
  '2147483648',
  '-2147483648',
  '-2147483649',
  '4503599627370496',
  '4503599627370497',
  '-4503599627370497',
  '9007199254740992',
] as const;

const VALUES = LITERALS.map(Number);

const DOMAINS = [
  [0, 1],
  [-1, 1],
  [-1e308, 1e308],
  [-1e-300, -5e-324],
  [-(2 ** 31), 2 ** 31],
  [-(2 ** 53), 2 ** 53],
  [1, 2],
] as const;

const NUMERIC_UNARY = [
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
  'cvr',
  'cvi',
  'not',
] as const;
const ARITHMETIC = ['add', 'sub', 'mul', 'div', 'atan', 'exp', 'idiv', 'mod', 'bitshift'] as const;
const LOGICAL = ['and', 'or', 'xor'] as const;
const COMPARISONS = ['eq', 'ne', 'ge', 'gt', 'le', 'lt'] as const;

const MAX_DEPTH = 6;
const MAX_NESTING = 3;
const STATEMENTS = 24;
const BATCH = 12;

type Type = 'number' | 'boolean';
type Random = (limit: number) => number;

export type Case = {
  readonly source: string;
  readonly domain: number[];
  readonly outputCount: number;
  readonly batch: number[][];
};

function randomFrom(seed: number): Random {
  let state = (seed * 0x9e3779b1) | 1;
  return (limit) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

function pick<T>(random: Random, items: readonly T[], fallback: T): T {
  return items[random(items.length)] ?? fallback;
}

function literal(random: Random): string {
  return pick(random, LITERALS, '0');
}

function unary(random: Random, stack: Type[]): string {
  if (stack.at(-1) === 'boolean' && random(2) === 0) return 'not';
  const name = pick(random, NUMERIC_UNARY, 'abs');
  if (name !== 'not') stack[stack.length - 1] = 'number';
  return random(6) === 0 ? `${name} ${name}` : name;
}

function combine(random: Random, stack: Type[]): string {
  const right = stack.pop() ?? 'number';
  const left = stack.pop() ?? 'number';
  if (random(3) === 0) {
    stack.push('boolean');
    return pick(random, COMPARISONS, 'eq');
  }
  if (random(4) === 0 || left === 'boolean' || right === 'boolean') {
    stack.push(left === 'boolean' && right === 'boolean' ? 'boolean' : 'number');
    return pick(random, LOGICAL, 'and');
  }
  stack.push('number');
  return pick(random, ARITHMETIC, 'add');
}

function preserving(random: Random, stack: Type[], nesting: number): string {
  const words: string[] = [];
  for (let step = random(4) + 1; step > 0; step--) {
    const choice = random(8);
    if (choice === 0 && nesting < MAX_NESTING) words.push(conditional(random, stack, nesting + 1));
    else if (choice === 1 && stack.length >= 2) {
      words.push('exch');
      stack.splice(-2, 2, stack.at(-1) ?? 'number', stack.at(-2) ?? 'number');
    } else if (choice <= 4) words.push(unary(random, stack));
    else if (choice === 5) {
      const position = random(stack.length);
      words.push(`${position} index`);
      stack.push(stack.at(-1 - position) ?? 'number');
      words.push(combine(random, stack));
    } else {
      words.push(literal(random));
      stack.push('number');
      words.push(combine(random, stack));
    }
  }
  return words.join(' ');
}

function condition(random: Random, stack: Type[]): string {
  const position = random(stack.length);
  if (stack.at(-1 - position) === 'boolean') return `${position} index`;
  return `${position} index ${literal(random)} ${pick(random, COMPARISONS, 'gt')}`;
}

function conditional(random: Random, stack: Type[], nesting: number): string {
  const test = condition(random, stack);
  const other = [...stack];
  const taken = preserving(random, stack, nesting);
  if (random(2) === 0) return `${test} {${taken}} if`;
  return `${test} {${taken}} {${preserving(random, other, nesting)}} ifelse`;
}

function chain(random: Random, stack: Type[]): string {
  const test = random(2) === 0 ? '1 index 0 gt' : `dup ${literal(random)} lt`;
  const plain = `${pick(random, ['1', '2', '1073741824'], '1')} add`;
  const changing = `${literal(random)} ${pick(random, ARITHMETIC, 'add')}`;
  const length = 8 + random(8);
  const changes = random(length);
  stack[stack.length - 1] = 'number';
  const links = Array.from({ length }, (_, link) => {
    const body = link < changes ? plain : random(3) === 0 ? changing : plain;
    return `${test} {${body}} if`;
  });
  return links.join(' ');
}

function statement(random: Random, stack: Type[]): string {
  const choice = random(16);
  if (choice <= 1 && stack.length < MAX_DEPTH) {
    stack.push('number');
    return literal(random);
  }
  if (choice === 2 && stack.length < MAX_DEPTH) {
    stack.push('boolean');
    return pick(random, ['true', 'false'], 'true');
  }
  if (choice === 3 && stack.length < MAX_DEPTH) {
    const position = random(stack.length);
    stack.push(stack.at(-1 - position) ?? 'number');
    return `${position} index`;
  }
  if (choice === 4 && stack.length * 2 <= MAX_DEPTH) {
    stack.push(...stack);
    return `${stack.length / 2} copy`;
  }
  if (choice === 5 && stack.length >= 2) {
    const size = stack.length;
    const shift = random(size);
    stack.unshift(...stack.splice(size - shift, shift));
    return `${size} ${shift} roll`;
  }
  if (choice === 6 && stack.length >= 2) {
    stack.pop();
    return 'pop';
  }
  if (choice <= 8 && stack.length >= 2) return combine(random, stack);
  if (choice === 9) return conditional(random, stack, 1);
  if (choice === 10 && stack.length >= 2 && random(3) === 0) return chain(random, stack);
  if (choice === 11 && stack.length < MAX_DEPTH) {
    stack.push('number');
    return 'dup cvr';
  }
  return unary(random, stack);
}

export function generate(seed: number): Case {
  const random = randomFrom(seed);
  const inputCount = 1 + random(3);
  const domain: number[] = [];
  for (let index = 0; index < inputCount; index++) domain.push(...pick(random, DOMAINS, [0, 1]));
  const stack: Type[] = Array.from({ length: inputCount }, () => 'number');
  const words: string[] = [];
  for (let step = 1 + random(STATEMENTS); step > 0; step--) words.push(statement(random, stack));
  const batch = Array.from({ length: BATCH }, () =>
    Array.from({ length: inputCount }, () =>
      random(4) === 0 ? (random(2001) - 1000) / 8 : (VALUES[random(VALUES.length)] ?? 0),
    ),
  );
  return { source: `{ ${words.join(' ')} }`, domain, outputCount: stack.length, batch };
}
