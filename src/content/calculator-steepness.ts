import { type CalculatorProgram, Opcode } from './calculator-program.ts';

const MAX_ANALYZED_INSTRUCTIONS = 4096;
const MAX_ANALYZED_VALUES = 256;
const RADIANS_PER_DEGREE = Math.PI / 180;

type Value = {
  readonly low: number;
  readonly high: number;
  readonly steepness: number;
};

export function calculatorSteepness(
  program: CalculatorProgram,
  domain: Float64Array,
  outputCount: number,
): number | undefined {
  if (program.length > MAX_ANALYZED_INSTRUCTIONS) return undefined;
  const stack: Value[] = [];
  for (let index = 0; index < domain.length; index += 2) {
    stack.push({ low: domain[index] ?? 0, high: domain[index + 1] ?? 0, steepness: 1 });
  }
  for (let index = 0; index < program.length; index++) {
    const operand = program.operands[index] ?? 0;
    if (!step(stack, program.codes[index] ?? 0, operand)) return undefined;
    const top = stack.at(-1);
    if (stack.length > MAX_ANALYZED_VALUES || (top !== undefined && !isBounded(top))) {
      return undefined;
    }
  }
  if (stack.length < outputCount) return undefined;
  return stack.slice(-outputCount).reduce((most, { steepness }) => Math.max(most, steepness), 0);
}

function step(stack: Value[], code: Opcode, operand: number): boolean {
  switch (code) {
    case Opcode.pushInteger:
    case Opcode.pushReal:
      stack.push({ low: operand, high: operand, steepness: 0 });
      return true;
    case Opcode.pop:
      return stack.pop() !== undefined;
    case Opcode.exch:
      return roll(stack, 2, 1);
    case Opcode.dup:
      return copyTop(stack, 1);
    case Opcode.copy:
      return copyTop(stack, constant(stack.pop()));
    case Opcode.index: {
      const depth = constant(stack.pop());
      const value = depth === undefined || depth < 0 ? undefined : stack.at(-1 - depth);
      if (value !== undefined) stack.push(value);
      return value !== undefined;
    }
    case Opcode.roll: {
      const shift = constant(stack.pop());
      return roll(stack, constant(stack.pop()), shift);
    }
    case Opcode.add:
    case Opcode.sub:
    case Opcode.mul:
    case Opcode.div:
    case Opcode.exp:
      return combineTop(stack, code);
    default:
      return changeTop(stack, code);
  }
}

function constant(value: Value | undefined): number | undefined {
  if (value === undefined || value.low !== value.high || value.steepness !== 0) return undefined;
  return Number.isSafeInteger(value.low) ? value.low : undefined;
}

function copyTop(stack: Value[], count: number | undefined): boolean {
  if (count === undefined || count < 0 || count > stack.length) return false;
  stack.push(...stack.slice(stack.length - count));
  return true;
}

function roll(stack: Value[], count: number | undefined, shift: number | undefined): boolean {
  if (count === undefined || shift === undefined || count < 0 || count > stack.length) return false;
  if (count === 0) return true;
  const rolled = stack.splice(stack.length - count);
  const start = (((-shift % count) + count) % count) | 0;
  stack.push(...rolled.slice(start), ...rolled.slice(0, start));
  return true;
}

function combineTop(stack: Value[], code: Opcode): boolean {
  const right = stack.pop();
  const left = stack.pop();
  if (left === undefined || right === undefined) return false;
  const value = combine(left, right, code);
  if (value !== undefined) stack.push(value);
  return value !== undefined;
}

function combine(left: Value, right: Value, code: Opcode): Value | undefined {
  const steepness = left.steepness + right.steepness;
  switch (code) {
    case Opcode.add:
      return { low: left.low + right.low, high: left.high + right.high, steepness };
    case Opcode.sub:
      return { low: left.low - right.high, high: left.high - right.low, steepness };
    case Opcode.mul:
      return product(left, right);
    case Opcode.div: {
      if (right.low <= 0 && right.high >= 0) return undefined;
      const nearest = Math.min(Math.abs(right.low), Math.abs(right.high));
      return product(left, {
        low: 1 / right.high,
        high: 1 / right.low,
        steepness: right.steepness / nearest ** 2,
      });
    }
    default: {
      const exponent = right.low;
      if (right.high !== exponent || right.steepness !== 0) return undefined;
      if (left.low < 0 || exponent < 1) return undefined;
      return {
        low: left.low ** exponent,
        high: left.high ** exponent,
        steepness: exponent * left.high ** (exponent - 1) * left.steepness,
      };
    }
  }
}

function product(left: Value, right: Value): Value {
  const corners = [
    left.low * right.low,
    left.low * right.high,
    left.high * right.low,
    left.high * right.high,
  ];
  return {
    low: Math.min(...corners),
    high: Math.max(...corners),
    steepness: magnitude(left) * right.steepness + magnitude(right) * left.steepness,
  };
}

function changeTop(stack: Value[], code: Opcode): boolean {
  const top = stack.pop();
  const value = top === undefined ? undefined : change(top, code);
  if (value !== undefined) stack.push(value);
  return value !== undefined;
}

function change(value: Value, code: Opcode): Value | undefined {
  const { low, high, steepness } = value;
  switch (code) {
    case Opcode.cvr:
      return value;
    case Opcode.neg:
      return { low: -high, high: -low, steepness };
    case Opcode.abs:
      return {
        low: low <= 0 && high >= 0 ? 0 : Math.min(Math.abs(low), Math.abs(high)),
        high: magnitude(value),
        steepness,
      };
    case Opcode.sin:
    case Opcode.cos:
      return { low: -1, high: 1, steepness: steepness * RADIANS_PER_DEGREE };
    case Opcode.sqrt:
      if (!(low > 0)) return undefined;
      return {
        low: Math.sqrt(low),
        high: Math.sqrt(high),
        steepness: steepness / (2 * Math.sqrt(low)),
      };
    default:
      return undefined;
  }
}

function magnitude({ low, high }: Value): number {
  return Math.max(Math.abs(low), Math.abs(high));
}

function isBounded({ low, high, steepness }: Value): boolean {
  return Number.isFinite(low) && Number.isFinite(high) && Number.isFinite(steepness);
}
