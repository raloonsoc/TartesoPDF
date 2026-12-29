import { whileAssuming } from './calculator-assumptions.ts';
import { Graph, Kind, NONE, UncompilableError } from './calculator-graph.ts';
import { MAX_STEPS, STACK_SIZE, toInteger } from './calculator-machine.ts';
import { type CalculatorProgram, Opcode } from './calculator-program.ts';

const MAX_MERGE_WORK = 1 << 26;
const STEPS_PER_DEADLINE_CHECK = 1 << 12;

export type LoweredProgram = {
  readonly graph: Graph;
  readonly statements: number[];
  readonly outputs: number[];
};

type Lowering = {
  readonly program: CalculatorProgram;
  readonly graph: Graph;
  stack: number[];
  steps: number;
  mergeWork: number;
  readonly checkDeadline: () => void;
  nextDeadlineCheck: number;
};

export function lowerCalculatorProgram(
  program: CalculatorProgram,
  domain: Float64Array,
  outputCount: number,
  checkDeadline: () => void,
): LoweredProgram {
  const graph = new Graph();
  const lowering: Lowering = {
    program,
    graph,
    stack: [],
    steps: 0,
    mergeWork: 0,
    checkDeadline,
    nextDeadlineCheck: 0,
  };
  for (let index = 0; index < domain.length / 2; index++) {
    lowering.stack.push(graph.input(index, domain[2 * index] ?? 0, domain[2 * index + 1] ?? 0));
  }
  lower(lowering, 0, program.length);
  const outputs: number[] = [];
  for (let index = outputCount - 1; index >= 0; index--) outputs[index] = pop(lowering);
  return { graph, statements: graph.region, outputs };
}

function lower(lowering: Lowering, start: number, end: number): void {
  const { codes, operands } = lowering.program;
  const graph = lowering.graph;
  let counter = start;
  while (counter < end) {
    const code: Opcode = codes[counter] ?? Opcode.pop;
    const operand = operands[counter] ?? 0;
    counter += 1;
    count(lowering, 1);
    switch (code) {
      case Opcode.pushInteger:
      case Opcode.pushReal:
        push(lowering, graph.constant(operand));
        break;
      case Opcode.pushBoolean:
        push(lowering, graph.constant(operand, Kind.boolean));
        break;
      case Opcode.jump:
        counter = operand;
        break;
      case Opcode.jumpIfFalse:
        counter = conditional(lowering, counter, operand);
        break;
      case Opcode.abs:
      case Opcode.neg:
      case Opcode.ceiling:
      case Opcode.floor:
      case Opcode.round:
      case Opcode.truncate:
      case Opcode.sqrt:
      case Opcode.sin:
      case Opcode.cos:
      case Opcode.ln:
      case Opcode.log:
      case Opcode.cvr:
      case Opcode.cvi:
      case Opcode.not:
        push(lowering, graph.unary(code, pop(lowering)));
        break;
      case Opcode.pop:
        pop(lowering);
        break;
      case Opcode.dup:
        copy(lowering, 1);
        break;
      case Opcode.copy:
        copy(lowering, popCount(lowering));
        break;
      case Opcode.exch:
        roll(lowering, 2, 1);
        break;
      case Opcode.index:
        index(lowering, popCount(lowering));
        break;
      case Opcode.roll: {
        const shift = popCount(lowering);
        roll(lowering, popCount(lowering), shift);
        break;
      }
      default: {
        const right = pop(lowering);
        push(lowering, graph.binary(code, pop(lowering), right));
        break;
      }
    }
  }
}

function conditional(lowering: Lowering, start: number, target: number): number {
  const { codes, operands } = lowering.program;
  const graph = lowering.graph;
  const alternative = codes[target - 1] === Opcode.jump && (operands[target - 1] ?? 0) > target;
  const thenEnd = alternative ? target - 1 : target;
  const end = alternative ? (operands[target - 1] ?? target) : target;
  if (alternative) count(lowering, 1);
  const condition = pop(lowering);
  const fixed = graph.constantValue(condition);
  if (fixed !== undefined) {
    if (fixed === 0) lower(lowering, target, end);
    else lower(lowering, start, thenEnd);
    return end;
  }
  lowering.mergeWork += 2 * lowering.stack.length + 1;
  if (lowering.mergeWork > MAX_MERGE_WORK) throw new UncompilableError('demasiadas ramas');
  const { id, branch } = graph.branch(condition);
  const before = lowering.stack.slice();
  whileAssuming(graph, condition, true, () => {
    graph.within(branch.taken, () => lower(lowering, start, thenEnd));
  });
  const thenStack = lowering.stack;
  lowering.stack = before;
  whileAssuming(graph, condition, false, () => {
    graph.within(branch.skipped, () => lower(lowering, target, end));
  });
  const stack = lowering.stack;
  if (stack.length !== thenStack.length) {
    throw new UncompilableError('las ramas dejan pilas de distinta altura');
  }
  for (let position = 0; position < stack.length; position++) {
    const taken = thenStack[position] ?? NONE;
    const skipped = stack[position] ?? NONE;
    if (taken !== skipped) stack[position] = graph.phi(id, taken, skipped);
  }
  return end;
}

function count(lowering: Lowering, steps: number): void {
  lowering.steps += steps;
  if (lowering.steps >= MAX_STEPS) throw new UncompilableError('demasiados pasos');
  if (lowering.steps < lowering.nextDeadlineCheck) return;
  lowering.nextDeadlineCheck = lowering.steps + STEPS_PER_DEADLINE_CHECK;
  lowering.checkDeadline();
}

function push(lowering: Lowering, value: number): void {
  if (lowering.stack.length < STACK_SIZE) lowering.stack.push(value);
}

function pop(lowering: Lowering): number {
  return lowering.stack.pop() ?? lowering.graph.constant(0);
}

function popCount(lowering: Lowering): number {
  const value = lowering.graph.constantValue(pop(lowering));
  if (value === undefined) {
    throw new UncompilableError('el número de elementos de la pila no es constante');
  }
  return value;
}

function copy(lowering: Lowering, requested: number): void {
  const stack = lowering.stack;
  const size = Math.min(toInteger(requested), stack.length, STACK_SIZE - stack.length);
  if (size <= 0) return;
  for (let position = stack.length - size, end = stack.length; position < end; position++) {
    stack.push(stack[position] ?? NONE);
  }
  count(lowering, size);
}

function index(lowering: Lowering, requested: number): void {
  const stack = lowering.stack;
  const position = stack.length - 1 - toInteger(requested);
  push(lowering, stack[position] ?? lowering.graph.constant(0));
}

function roll(lowering: Lowering, requested: number, offset: number): void {
  const stack = lowering.stack;
  const size = toInteger(requested);
  if (size <= 1 || size > stack.length) return;
  const amount = ((toInteger(offset) % size) + size) % size;
  if (amount === 0) return;
  const top = stack.splice(stack.length - amount, amount);
  stack.splice(stack.length - (size - amount), 0, ...top);
  count(lowering, size);
}
