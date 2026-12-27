import type { CosDocument } from '../cos/document.ts';
import type { PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import {
  MAX_CALCULATOR_BYTES,
  Opcode,
  parseCalculatorProgram,
  type CalculatorProgram,
} from './calculator-program.ts';
import {
  chargeBudget,
  type CompileBudget,
  clamp,
  clampRange,
  MAX_FUNCTION_INPUTS,
  MAX_FUNCTION_OUTPUTS,
  readDomain,
  readRequiredRange,
} from './function-values.ts';
import type { CompiledFunction } from './pdf-function.ts';

const STACK_SIZE = 256;
const MAX_STEPS = 1 << 22;
const STEPS_PER_CHARGE = 1 << 12;
const STEP_WORK = 16;
const DEGREES_PER_RADIAN = 180 / Math.PI;
const FULL_TURN = 360;
const MIN_INTEGER = -(2 ** 31);
const MAX_INTEGER = 2 ** 31 - 1;
const INTEGER_BITS = 32;

enum Tag {
  real,
  integer,
  boolean,
}

export function compileCalculatorFunction(
  document: CosDocument,
  stream: PdfStream,
  budget: CompileBudget,
): CompiledFunction {
  const dictionary = stream.dictionary;
  const domain = readDomain(document, dictionary, MAX_FUNCTION_INPUTS, 'función de tipo 4');
  const range = readRequiredRange(document, dictionary, 'función de tipo 4');
  const inputCount = domain.length / 2;
  const outputCount = range.length / 2;
  if (outputCount > MAX_FUNCTION_OUTPUTS) {
    throw new PdfError(`La función de tipo 4 supera los ${MAX_FUNCTION_OUTPUTS} resultados`);
  }
  const source = document.readStream(stream, MAX_CALCULATOR_BYTES);
  chargeBudget(budget, 'bytes', source.length);
  const program = parseCalculatorProgram(source);
  chargeBudget(budget, 'instructions', program.length);
  const machine = new Machine();
  let pendingSteps = 0;
  return {
    inputCount,
    outputCount,
    evaluate(inputs, outputs, outputOffset) {
      machine.reset();
      for (let index = 0; index < inputCount; index++) {
        const low = domain[2 * index] ?? 0;
        const high = domain[2 * index + 1] ?? 0;
        machine.push(clamp(inputs[index] ?? 0, low, high), Tag.real);
      }
      try {
        machine.run(program);
      } finally {
        pendingSteps += machine.executedSteps;
        if (pendingSteps >= STEPS_PER_CHARGE) {
          document.chargeWork(pendingSteps * STEP_WORK);
          pendingSteps = 0;
        }
      }
      for (let index = outputCount - 1; index >= 0; index--) {
        outputs[outputOffset + index] = machine.pop();
      }
      clampRange(outputs, outputOffset, outputCount, range);
    },
  };
}

class Machine {
  private readonly values = new Float64Array(STACK_SIZE);
  private readonly tags = new Uint8Array(STACK_SIZE);
  private depth = 0;
  private tag: Tag = Tag.real;
  private steps = 0;

  get executedSteps(): number {
    return this.steps;
  }

  reset(): void {
    this.depth = 0;
    this.steps = 0;
  }

  push(value: number, tag: Tag): void {
    if (this.depth >= STACK_SIZE) return;
    this.values[this.depth] = Number.isFinite(value) ? value : 0;
    this.tags[this.depth] = tag;
    this.depth += 1;
  }

  pop(): number {
    if (this.depth === 0) {
      this.tag = Tag.integer;
      return 0;
    }
    this.depth -= 1;
    this.tag = this.tags[this.depth] ?? Tag.real;
    return this.values[this.depth] ?? 0;
  }

  run(program: CalculatorProgram): void {
    const { codes, operands, length } = program;
    let counter = 0;
    while (counter < length && this.steps < MAX_STEPS) {
      const code: Opcode = codes[counter] ?? Opcode.pop;
      const operand = operands[counter] ?? 0;
      counter += 1;
      this.steps += 1;
      switch (code) {
        case Opcode.pushInteger:
          this.push(operand, Tag.integer);
          break;
        case Opcode.pushReal:
          this.push(operand, Tag.real);
          break;
        case Opcode.pushBoolean:
          this.push(operand, Tag.boolean);
          break;
        case Opcode.jump:
          counter = operand;
          break;
        case Opcode.jumpIfFalse:
          if (this.pop() === 0) counter = operand;
          break;
        case Opcode.abs:
        case Opcode.neg:
        case Opcode.ceiling:
        case Opcode.floor:
        case Opcode.round:
        case Opcode.truncate:
          this.keepType(code);
          break;
        case Opcode.sqrt:
        case Opcode.sin:
        case Opcode.cos:
        case Opcode.ln:
        case Opcode.log:
        case Opcode.cvr:
          this.toReal(code);
          break;
        case Opcode.cvi:
          this.push(toInteger(Math.trunc(this.pop())), Tag.integer);
          break;
        case Opcode.not: {
          const value = this.pop();
          if (this.tag === Tag.boolean) this.push(value === 0 ? 1 : 0, Tag.boolean);
          else this.push(~value, Tag.integer);
          break;
        }
        case Opcode.add:
        case Opcode.sub:
        case Opcode.mul:
          this.arithmetic(code);
          break;
        case Opcode.div:
        case Opcode.atan:
        case Opcode.exp:
          this.realBinary(code);
          break;
        case Opcode.idiv:
        case Opcode.mod:
        case Opcode.bitshift:
          this.integerBinary(code);
          break;
        case Opcode.and:
        case Opcode.or:
        case Opcode.xor:
          this.logical(code);
          break;
        case Opcode.eq:
        case Opcode.ne:
        case Opcode.ge:
        case Opcode.gt:
        case Opcode.le:
        case Opcode.lt:
          this.compare(code);
          break;
        case Opcode.pop:
          this.pop();
          break;
        case Opcode.dup:
          this.copy(1);
          break;
        case Opcode.copy:
          this.copy(this.pop());
          break;
        case Opcode.exch:
          this.roll(2, 1);
          break;
        case Opcode.index:
          this.index(this.pop());
          break;
        case Opcode.roll: {
          const shift = this.pop();
          this.roll(this.pop(), shift);
          break;
        }
      }
    }
  }

  private keepType(code: Opcode): void {
    const value = this.pop();
    const tag = this.tag;
    let result = value;
    if (code === Opcode.abs) result = Math.abs(value);
    else if (code === Opcode.neg) result = -value;
    else if (code === Opcode.ceiling) result = Math.ceil(value);
    else if (code === Opcode.floor) result = Math.floor(value);
    else if (code === Opcode.round) result = Math.floor(value + 0.5);
    else result = Math.trunc(value);
    this.push(result, tag === Tag.integer && result <= MAX_INTEGER ? Tag.integer : Tag.real);
  }

  private toReal(code: Opcode): void {
    const value = this.pop();
    let result = value;
    if (code === Opcode.sqrt) result = Math.sqrt(value);
    else if (code === Opcode.sin) result = Math.sin(value / DEGREES_PER_RADIAN);
    else if (code === Opcode.cos) result = Math.cos(value / DEGREES_PER_RADIAN);
    else if (code === Opcode.ln) result = Math.log(value);
    else if (code === Opcode.log) result = Math.log10(value);
    this.push(result, Tag.real);
  }

  private arithmetic(code: Opcode): void {
    const right = this.pop();
    const rightTag = this.tag;
    const left = this.pop();
    const integers = this.tag === Tag.integer && rightTag === Tag.integer;
    let result = left + right;
    if (code === Opcode.sub) result = left - right;
    else if (code === Opcode.mul) result = left * right;
    const fits = integers && result >= MIN_INTEGER && result <= MAX_INTEGER;
    this.push(result, fits ? Tag.integer : Tag.real);
  }

  private realBinary(code: Opcode): void {
    const right = this.pop();
    const left = this.pop();
    if (code === Opcode.div) {
      this.push(right === 0 ? 0 : left / right, Tag.real);
      return;
    }
    if (code === Opcode.exp) {
      this.push(left ** right, Tag.real);
      return;
    }
    const degrees = Math.atan2(left, right) * DEGREES_PER_RADIAN;
    this.push(degrees < 0 ? degrees + FULL_TURN : degrees, Tag.real);
  }

  private integerBinary(code: Opcode): void {
    const right = toInteger(this.pop());
    const left = toInteger(this.pop());
    if (code === Opcode.bitshift) {
      this.push(shift(left, right), Tag.integer);
      return;
    }
    if (right === 0) {
      this.push(0, Tag.integer);
      return;
    }
    const result = code === Opcode.idiv ? Math.trunc(left / right) : left % right;
    this.push(toInteger(result), Tag.integer);
  }

  private logical(code: Opcode): void {
    const right = this.pop();
    const rightTag = this.tag;
    const left = this.pop();
    const tag = this.tag === Tag.boolean && rightTag === Tag.boolean ? Tag.boolean : Tag.integer;
    if (code === Opcode.and) this.push(left & right, tag);
    else if (code === Opcode.or) this.push(left | right, tag);
    else this.push(left ^ right, tag);
  }

  private compare(code: Opcode): void {
    const right = this.pop();
    const rightTag = this.tag;
    const left = this.pop();
    const sameKind = (this.tag === Tag.boolean) === (rightTag === Tag.boolean);
    let result: boolean;
    if (code === Opcode.eq) result = sameKind && left === right;
    else if (code === Opcode.ne) result = !sameKind || left !== right;
    else if (code === Opcode.ge) result = left >= right;
    else if (code === Opcode.gt) result = left > right;
    else if (code === Opcode.le) result = left <= right;
    else result = left < right;
    this.push(result ? 1 : 0, Tag.boolean);
  }

  private copy(requested: number): void {
    const count = Math.min(toInteger(requested), this.depth, STACK_SIZE - this.depth);
    if (count <= 0) return;
    const start = this.depth - count;
    this.values.copyWithin(this.depth, start, this.depth);
    this.tags.copyWithin(this.depth, start, this.depth);
    this.depth += count;
    this.steps += count;
  }

  private index(requested: number): void {
    const position = this.depth - 1 - toInteger(requested);
    if (position < 0 || position >= this.depth) {
      this.push(0, Tag.integer);
      return;
    }
    this.push(this.values[position] ?? 0, this.tags[position] ?? Tag.real);
  }

  private roll(requested: number, offset: number): void {
    const count = toInteger(requested);
    if (count <= 1 || count > this.depth) return;
    const amount = ((toInteger(offset) % count) + count) % count;
    if (amount === 0) return;
    const start = this.depth - count;
    this.reverse(start, this.depth - 1);
    this.reverse(start, start + amount - 1);
    this.reverse(start + amount, this.depth - 1);
    this.steps += count;
  }

  private reverse(first: number, last: number): void {
    for (let low = first, high = last; low < high; low++, high--) {
      const value = this.values[low] ?? 0;
      const tag = this.tags[low] ?? Tag.real;
      this.values[low] = this.values[high] ?? 0;
      this.tags[low] = this.tags[high] ?? Tag.real;
      this.values[high] = value;
      this.tags[high] = tag;
    }
  }
}

function shift(value: number, amount: number): number {
  if (Math.abs(amount) >= INTEGER_BITS) return 0;
  return amount >= 0 ? value << amount : (value >>> -amount) | 0;
}

function toInteger(value: number): number {
  return Math.trunc(clamp(value, MIN_INTEGER, MAX_INTEGER));
}
