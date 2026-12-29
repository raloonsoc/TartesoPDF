import { lowerCalculatorProgram } from './calculator-lowering.ts';
import { HEAP_ADDRESS, startCalculator } from './calculator-module.ts';
import { Operation } from './calculator-operations.ts';
import {
  type CalculatorPlan,
  FLAGS_SHIFT,
  INSTRUCTION_WORDS,
  LEFT_CONSTANT,
  type Port,
  PORT_WORDS,
  planProgram,
  RIGHT_CONSTANT,
} from './calculator-plan.ts';
import type { CalculatorProgram } from './calculator-program.ts';

const OPERATION_MASK = 0xffff;
const VALUE_BYTES = Float64Array.BYTES_PER_ELEMENT;
const WORD_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const VECTOR_BYTES = 16;
const VECTOR_LANES = VECTOR_BYTES / VALUE_BYTES;
const LANES_PER_ROUND = 16;
const STRAIGHT_BATCH = 512;
const BRANCHED_BATCH = 128;
const MAX_COLUMN_BYTES = 1 << 20;
const OPERATIONS_PER_BATCH = 1 << 27;
const EVALUATION_WORK = 16;
const OPERATIONS_PER_WORK_UNIT = 32;

export type CalculatorKernel = {
  readonly plan: CalculatorPlan;
  readonly inputCount: number;
  readonly outputCount: number;
  readonly batch: number;
  readonly work: number;
};

export type CalculatorInstance = {
  readonly records: Float64Array;
  readonly run: (count: number) => void;
};

export function compileCalculatorKernel(
  program: CalculatorProgram,
  domain: Float64Array,
  outputCount: number,
  checkDeadline: () => void,
): CalculatorKernel {
  const lowered = lowerCalculatorProgram(program, domain, outputCount, checkDeadline);
  const plan = planProgram(lowered, checkDeadline);
  return {
    plan,
    inputCount: domain.length / 2,
    outputCount,
    batch: batchFor(plan),
    work: EVALUATION_WORK + Math.floor(plan.liveCount / OPERATIONS_PER_WORK_UNIT),
  };
}

function batchFor({ slotCount, liveCount, branched }: CalculatorPlan): number {
  const cached = Math.floor(MAX_COLUMN_BYTES / (Math.max(slotCount, 1) * VALUE_BYTES));
  const affordable = Math.floor(OPERATIONS_PER_BATCH / Math.max(liveCount, 1));
  const lanes = Math.min(branched ? BRANCHED_BATCH : STRAIGHT_BATCH, cached, affordable);
  return Math.max(LANES_PER_ROUND, lanes - (lanes % LANES_PER_ROUND));
}

export function instantiateCalculatorKernel(kernel: CalculatorKernel): CalculatorInstance {
  const { plan, inputCount, outputCount, batch } = kernel;
  const stride = inputCount + outputCount;
  let end = HEAP_ADDRESS;
  const reserve = (bytes: number): number => {
    const address = end;
    end += Math.ceil(bytes / VECTOR_BYTES) * VECTOR_BYTES;
    return address;
  };
  const columnBytes = batch * VALUE_BYTES;
  const records = reserve(batch * stride * VALUE_BYTES);
  const inputs = reserve(plan.inputs.length * PORT_WORDS * WORD_BYTES);
  const outputs = reserve(plan.outputs.length * PORT_WORDS * WORD_BYTES);
  const constants = reserve(plan.constants.length * VECTOR_BYTES);
  const instructions = reserve(plan.instructions.length * WORD_BYTES);
  const columns = reserve(plan.slotCount * columnBytes);
  const { memory, header, run } = startCalculator(end);
  const slotAt = (slot: number): number => columns + slot * columnBytes;
  const constantAt = (index: number): number => constants + index * VECTOR_BYTES;
  const portsAt = (address: number, ports: readonly Port[], firstOffset: number): void => {
    const words = new Uint32Array(memory, address, ports.length * PORT_WORDS);
    ports.forEach(({ index, place }, position) => {
      const from = place.constant ? constantAt(place.position) : slotAt(place.position);
      words.set([from, place.constant ? 0 : 1, firstOffset + index], position * PORT_WORDS);
    });
  };
  portsAt(inputs, plan.inputs, 0);
  portsAt(outputs, plan.outputs, inputCount);
  const splats = new Float64Array(memory, constants, plan.constants.length * VECTOR_LANES);
  plan.constants.forEach((value, index) => {
    splats.fill(value, index * VECTOR_LANES, (index + 1) * VECTOR_LANES);
  });
  relocate(
    plan.instructions,
    new Uint32Array(memory, instructions, plan.instructions.length),
    slotAt,
    constantAt,
  );
  const instructionCount = plan.instructions.length / INSTRUCTION_WORDS;
  header.set([
    instructions,
    instructionCount,
    records,
    stride,
    inputs,
    plan.inputs.length,
    outputs,
    plan.outputs.length,
  ]);
  return { records: new Float64Array(memory, records, batch * stride), run: (count) => run(count) };
}

function relocate(
  source: Uint32Array,
  target: Uint32Array,
  slotAt: (slot: number) => number,
  constantAt: (index: number) => number,
): void {
  for (let at = 0; at < source.length; at += INSTRUCTION_WORDS) {
    const head = source[at] ?? 0;
    const constants = head >>> FLAGS_SHIFT;
    const left = source[at + 2] ?? 0;
    const right = source[at + 3] ?? 0;
    const extra = source[at + 4] ?? 0;
    target[at] = head;
    target[at + 1] = slotAt(source[at + 1] ?? 0);
    target[at + 2] = (constants & LEFT_CONSTANT) === 0 ? slotAt(left) : constantAt(left);
    target[at + 3] = (constants & RIGHT_CONSTANT) === 0 ? slotAt(right) : constantAt(right);
    target[at + 4] = locate(head & OPERATION_MASK, extra, slotAt, constantAt);
  }
}

function locate(
  operation: Operation,
  extra: number,
  slotAt: (slot: number) => number,
  constantAt: (index: number) => number,
): number {
  if (operation === Operation.select) return slotAt(extra);
  if (operation === Operation.naturalMod) return constantAt(extra);
  return extra;
}
