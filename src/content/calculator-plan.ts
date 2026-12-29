import { Node } from './calculator-graph.ts';
import type { LoweredProgram } from './calculator-lowering.ts';
import { checksItself, commutes, Operation, operationOf } from './calculator-operations.ts';
import { orderProgram, type Order, type Step } from './calculator-order.ts';

export const INSTRUCTION_WORDS = 5;
export const PORT_WORDS = 3;
export const FLAGS_SHIFT = 16;
export const LEFT_CONSTANT = 1;
export const RIGHT_CONSTANT = 2;
const CHECKED = 4;
const RECIPROCAL_MARGIN = 1 + 2 * Number.EPSILON;
const NEGATIVE_ZERO = '-0';
const FOREVER = Number.MAX_SAFE_INTEGER;

export type CalculatorPlan = {
  readonly instructions: Uint32Array;
  readonly constants: Float64Array;
  readonly inputs: readonly Port[];
  readonly outputs: readonly Port[];
  readonly slotCount: number;
  readonly liveCount: number;
  readonly branched: boolean;
};

export type Port = {
  readonly index: number;
  readonly place: Place;
};

type Place = {
  readonly constant: boolean;
  readonly position: number;
};

type Emitted = {
  readonly operation: Operation;
  readonly target: number;
  readonly left: Place;
  readonly right: Place;
  readonly extra: number;
  readonly checked: boolean;
};

export function planProgram(program: LoweredProgram, checkDeadline: () => void): CalculatorPlan {
  const order = orderProgram(program);
  checkDeadline();
  const planner = new Planner(program, order);
  planner.run();
  checkDeadline();
  return planner.finish();
}

class Planner {
  private readonly lastUse = new Map<number, number>();
  private readonly slots = new Map<number, number>();
  private readonly free: number[] = [];
  private readonly constants = new Map<number | typeof NEGATIVE_ZERO, number>();
  private readonly constantValues: number[] = [];
  private readonly emitted: Emitted[] = [];
  private readonly jumps: { readonly at: number; readonly step: Step & { kind: 'jump' } }[] = [];
  private readonly inputs: Port[] = [];
  private slotCount = 0;

  constructor(
    private readonly program: LoweredProgram,
    private readonly order: Order,
  ) {}

  run(): void {
    const { graph, outputs } = this.program;
    const { steps, live } = this.order;
    steps.forEach((step, position) => {
      this.countUses(step, position);
    });
    for (const output of outputs) this.use(output, FOREVER);
    for (let id = 0; id < graph.size; id++) {
      if (live[id] !== 1 || graph.operations[id] !== Node.input) continue;
      this.inputs.push({ index: graph.left[id] ?? 0, place: slot(this.allocate(id)) });
    }
    steps.forEach((step, position) => {
      this.emitStep(step, position);
    });
  }

  finish(): CalculatorPlan {
    const outputs = this.program.outputs.map((id, index) => ({ index, place: this.placeOf(id) }));
    const instructions = new Uint32Array(this.emitted.length * INSTRUCTION_WORDS);
    this.emitted.forEach(({ operation, target, left, right, extra, checked }, index) => {
      const constants =
        (left.constant ? LEFT_CONSTANT : 0) |
        (right.constant ? RIGHT_CONSTANT : 0) |
        (checked ? CHECKED : 0);
      instructions.set(
        [operation | (constants << FLAGS_SHIFT), target, left.position, right.position, extra],
        index * INSTRUCTION_WORDS,
      );
    });
    for (const { at, step } of this.jumps) {
      instructions[at * INSTRUCTION_WORDS + INSTRUCTION_WORDS - 1] = step.target.position;
    }
    return {
      instructions,
      constants: Float64Array.from(this.constantValues),
      inputs: this.inputs,
      outputs,
      slotCount: this.slotCount,
      liveCount: this.order.liveCount,
      branched: this.jumps.length > 0,
    };
  }

  private ownerOf(id: number): number {
    return this.order.aliases.get(id) ?? id;
  }

  private use(id: number, position: number): void {
    this.lastUse.set(this.ownerOf(id), position);
  }

  private countUses(step: Step, position: number): void {
    const { graph } = this.program;
    if (step.kind === 'label') return;
    if (step.kind === 'value') {
      this.use(graph.left[step.id] ?? 0, position);
      const right = graph.right[step.id] ?? -1;
      if (right >= 0) this.use(right, position);
      return;
    }
    this.use(step.condition, position);
    if (step.kind === 'jump') return;
    for (const phi of step.phis) {
      this.use(graph.left[phi] ?? 0, position);
      this.use(graph.right[phi] ?? 0, position);
    }
  }

  private allocate(id: number): number {
    const position = this.free.pop() ?? this.slotCount++;
    this.slots.set(this.ownerOf(id), position);
    return position;
  }

  private release(id: number, position: number): void {
    const owner = this.ownerOf(id);
    const held = this.slots.get(owner);
    if (held === undefined || this.lastUse.get(owner) !== position) return;
    this.slots.delete(owner);
    this.free.push(held);
  }

  private placeOf(id: number): Place {
    const { graph } = this.program;
    if (graph.operations[id] !== Node.constant) {
      const position = this.slots.get(this.ownerOf(id));
      if (position === undefined) throw new RangeError('Valor de calculadora sin sitio');
      return slot(position);
    }
    return { constant: true, position: this.constantAt(graph.low[id] ?? 0) };
  }

  private constantAt(value: number): number {
    const key = Object.is(value, -0) ? NEGATIVE_ZERO : value;
    let position = this.constants.get(key);
    if (position === undefined) {
      position = this.constantValues.length;
      this.constantValues.push(value);
      this.constants.set(key, position);
    }
    return position;
  }

  private emit(
    operation: Operation,
    target: number,
    left: Place,
    right = left,
    extra = 0,
    checked = false,
  ): void {
    this.emitted.push({ operation, target, left, right, extra, checked });
  }

  private emitStep(step: Step, position: number): void {
    if (step.kind === 'label') {
      step.label.position = this.emitted.length;
      return;
    }
    if (step.kind === 'value') {
      this.emitValue(step.id, position);
      return;
    }
    if (step.kind === 'jump') {
      const operation = step.unless === 'any' ? Operation.jumpIfNone : Operation.jumpIfAll;
      this.jumps.push({ at: this.emitted.length, step });
      this.emit(operation, 0, this.placeOf(step.condition));
      this.release(step.condition, position);
      return;
    }
    this.emitMerge(step.condition, step.phis, position);
  }

  private emitValue(id: number, position: number): void {
    const { graph } = this.program;
    const leftId = graph.left[id] ?? 0;
    const rightId = graph.right[id] ?? -1;
    const left = this.placeOf(leftId);
    const right = rightId >= 0 ? this.placeOf(rightId) : left;
    this.release(leftId, position);
    if (rightId >= 0) this.release(rightId, position);
    const target = this.allocate(id);
    const operation = operationOf(graph, id);
    const unchecked = graph.unchecked[id] === true;
    const fused = unchecked && checksItself(operation);
    const extra =
      operation === Operation.naturalMod
        ? this.constantAt((1 / (graph.low[rightId] ?? 1)) * RECIPROCAL_MARGIN)
        : 0;
    const swapped = left.constant && commutes(operation);
    const [first, second] = swapped ? [right, left] : [left, right];
    this.emit(operation, target, first, second, extra, fused);
    if (unchecked && !fused) this.emit(Operation.finite, target, slot(target));
  }

  private emitMerge(conditionId: number, phis: readonly number[], position: number): void {
    const { graph } = this.program;
    const condition = this.placeOf(conditionId);
    const operands = phis.map((phi) => ({
      left: this.placeOf(graph.left[phi] ?? 0),
      right: this.placeOf(graph.right[phi] ?? 0),
    }));
    const lastRead = new Map<number, number>();
    operands.forEach(({ left, right }, index) => {
      if (!left.constant) lastRead.set(left.position, index);
      if (!right.constant) lastRead.set(right.position, index);
    });
    lastRead.set(condition.position, phis.length);
    const merged = phis.map((phi, index) => {
      const place = operands[index];
      if (place === undefined) throw new RangeError('Rama de calculadora sin operandos');
      const home = this.slots.get(this.ownerOf(phi));
      const settled = home !== undefined && (lastRead.get(home) ?? 0) <= index;
      const target = settled ? home : (this.free.pop() ?? this.slotCount++);
      this.emit(Operation.select, target, place.left, place.right, condition.position);
      return target;
    });
    this.release(conditionId, position);
    for (const phi of phis) {
      this.release(graph.left[phi] ?? 0, position);
      this.release(graph.right[phi] ?? 0, position);
    }
    phis.forEach((phi, index) => {
      this.settle(phi, merged[index] ?? 0);
    });
  }

  private settle(phi: number, merged: number): void {
    const owner = this.ownerOf(phi);
    const home = this.slots.get(owner);
    if (home === merged) return;
    if (home === undefined) {
      this.slots.set(owner, merged);
      return;
    }
    this.emit(Operation.move, home, slot(merged));
    this.free.push(merged);
  }
}

function slot(position: number): Place {
  return { constant: false, position };
}
