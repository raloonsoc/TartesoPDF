import type { Graph } from './calculator-graph.ts';
import { Opcode } from './calculator-program.ts';

const MAX_DEPTH = 4;
const RELATIVE_SLACK = 1e-12;
const UNDERFLOW_SLACK = 1e-150;

type Narrowed = {
  readonly id: number;
  readonly low: number;
  readonly high: number;
};

export function whileAssuming(
  graph: Graph,
  condition: number,
  holds: boolean,
  build: () => void,
): void {
  const narrowed: Narrowed[] = [];
  assume(graph, condition, holds, narrowed, 0);
  try {
    build();
  } finally {
    for (const { id, low, high } of narrowed.reverse()) {
      graph.low[id] = low;
      graph.high[id] = high;
    }
  }
}

function assume(
  graph: Graph,
  condition: number,
  holds: boolean,
  narrowed: Narrowed[],
  depth: number,
): void {
  if (depth > MAX_DEPTH) return;
  const left = graph.left[condition] ?? 0;
  const right = graph.right[condition] ?? 0;
  switch (graph.operations[condition]) {
    case Opcode.lt:
    case Opcode.le: {
      const [smaller, larger] = holds ? [left, right] : [right, left];
      narrow(graph, smaller, Number.NEGATIVE_INFINITY, graph.high[larger] ?? 0, narrowed, depth);
      narrow(graph, larger, graph.low[smaller] ?? 0, Number.POSITIVE_INFINITY, narrowed, depth);
      return;
    }
    case Opcode.not:
      if (graph.isBoolean(left)) assume(graph, left, !holds, narrowed, depth + 1);
      return;
    case Opcode.and:
    case Opcode.or:
      if (!graph.isBoolean(condition)) return;
      if (holds !== (graph.operations[condition] === Opcode.and)) return;
      assume(graph, left, holds, narrowed, depth + 1);
      assume(graph, right, holds, narrowed, depth + 1);
      return;
    default:
  }
}

function narrow(
  graph: Graph,
  id: number,
  atLeast: number,
  atMost: number,
  narrowed: Narrowed[],
  depth: number,
): void {
  if (depth > MAX_DEPTH || graph.constantValue(id) !== undefined) return;
  const low = graph.low[id] ?? 0;
  const high = graph.high[id] ?? 0;
  const lowest = Math.max(low, atLeast);
  const highest = Math.min(high, atMost);
  if (lowest > highest || (lowest === low && highest === high)) return;
  narrowed.push({ id, low, high });
  graph.low[id] = lowest;
  graph.high[id] = highest;
  if (graph.unchecked[id] === true) return;
  narrowOperands(graph, id, lowest, highest, narrowed, depth + 1);
}

function narrowOperands(
  graph: Graph,
  id: number,
  low: number,
  high: number,
  narrowed: Narrowed[],
  depth: number,
): void {
  const left = graph.left[id] ?? 0;
  const right = graph.right[id] ?? 0;
  const within = (operand: number, atLeast: number, atMost: number): void => {
    narrow(graph, operand, loosened(atLeast, -1), loosened(atMost, 1), narrowed, depth);
  };
  switch (graph.operations[id]) {
    case Opcode.add:
      within(left, less(low, graph.high[right] ?? 0), more(high, -(graph.low[right] ?? 0)));
      within(right, less(low, graph.high[left] ?? 0), more(high, -(graph.low[left] ?? 0)));
      return;
    case Opcode.sub:
      within(left, less(low, -(graph.low[right] ?? 0)), more(high, graph.high[right] ?? 0));
      within(right, less(graph.low[left] ?? 0, high), more(graph.high[left] ?? 0, -low));
      return;
    case Opcode.neg:
      within(left, -high, -low);
      return;
    case Opcode.abs:
      within(left, -high, high);
      return;
    case Opcode.mul:
      if (left === right) within(left, -Math.sqrt(high), Math.sqrt(high));
      return;
    default:
  }
}

function less(bound: number, removed: number): number {
  return bound - removed - roundingOf(bound, removed);
}

function more(bound: number, added: number): number {
  return bound + added + roundingOf(bound, added);
}

function roundingOf(first: number, second: number): number {
  const slack = Math.max(Math.abs(first), Math.abs(second)) * RELATIVE_SLACK;
  return Number.isFinite(slack) ? slack : 0;
}

function loosened(bound: number, direction: number): number {
  return bound + direction * (Math.abs(bound) * RELATIVE_SLACK + UNDERFLOW_SLACK);
}
