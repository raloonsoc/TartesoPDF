import { type Branch, type Graph, Node, operandsOf } from './calculator-graph.ts';
import { Opcode } from './calculator-program.ts';
import { reprOf } from './calculator-writer.ts';

const MAX_COMPARED_NODES = 64;
const MIN_RUN_BRANCHES = 8;
const MAX_RUNS = 16;

export type Run = {
  readonly start: number;
  readonly end: number;
  readonly aliases: ReadonlyMap<number, number>;
};

type Steps = {
  readonly stepOf: Map<number, number>;
  readonly retiredAt: Map<number, number>;
  readonly runOfStep: Run[];
  readonly variables: Set<number>;
};

export function findRuns(
  graph: Graph,
  statements: readonly number[],
  live: Uint8Array,
  outputs: readonly number[],
): Run[] {
  const runs = findCandidates(graph, statements, live);
  if (runs.length === 0) return runs;
  const rejected = leaking(graph, numberSteps(graph, statements, live, runs), live, outputs);
  return runs.filter((run) => !rejected.has(run));
}

function findCandidates(graph: Graph, statements: readonly number[], live: Uint8Array): Run[] {
  const runs: Run[] = [];
  let position = 0;
  while (position < statements.length && runs.length < MAX_RUNS) {
    const first = graph.branches.get(statements[position] ?? -1);
    if (first === undefined) {
      position++;
      continue;
    }
    const run = extend(graph, statements, live, position, first);
    if (run === undefined) position++;
    else {
      runs.push(run);
      position = run.end;
    }
  }
  return runs;
}

function extend(
  graph: Graph,
  statements: readonly number[],
  live: Uint8Array,
  start: number,
  first: Branch,
): Run | undefined {
  const aliases = new Map<number, number>();
  const holders = new Set(first.phis.filter((phi) => live[phi] === 1));
  let previous = first;
  let end = start + 1;
  let branches = 1;
  for (let position = start + 1; position < statements.length; position++) {
    const branch = graph.branches.get(statements[position] ?? -1);
    if (branch === undefined) continue;
    if (branch.skipped.some((statement) => live[statement] === 1)) break;
    const budget = { nodes: MAX_COMPARED_NODES };
    if (!matches(graph, branch.condition, previous, previous.condition, budget)) break;
    const phis = branch.phis.filter((phi) => live[phi] === 1);
    const replaced = phis.map((phi) => graph.right[phi] ?? -1);
    if (!replaced.every((holder) => holders.has(holder))) break;
    if (phis.some((phi, index) => reprOf(graph, phi) !== reprOf(graph, replaced[index] ?? -1))) {
      break;
    }
    if (new Set(replaced).size !== replaced.length) break;
    phis.forEach((phi, index) => {
      const holder = replaced[index] ?? -1;
      holders.delete(holder);
      holders.add(phi);
      aliases.set(phi, aliases.get(holder) ?? holder);
    });
    previous = branch;
    end = position + 1;
    branches++;
  }
  return branches < MIN_RUN_BRANCHES ? undefined : { start, end, aliases };
}

function matches(
  graph: Graph,
  later: number,
  branch: Branch,
  earlier: number,
  budget: { nodes: number },
): boolean {
  if (branch.phis.includes(later)) return graph.right[later] === earlier;
  if (later === earlier) return true;
  if (--budget.nodes < 0) return false;
  const operation = graph.operations[later];
  if (operation !== graph.operations[earlier]) return false;
  if (operation === Node.constant || operation === Node.input || operation === Node.phi) {
    return false;
  }
  const left = graph.left[later] ?? -1;
  const right = graph.right[later] ?? -1;
  const otherLeft = graph.left[earlier] ?? -1;
  const otherRight = graph.right[earlier] ?? -1;
  if (right < 0) return matches(graph, left, branch, otherLeft, budget);
  if (
    matches(graph, left, branch, otherLeft, budget) &&
    matches(graph, right, branch, otherRight, budget)
  ) {
    return true;
  }
  const commutative =
    operation === Opcode.add || operation === Opcode.mul || operation === Opcode.and;
  return (
    commutative &&
    matches(graph, left, branch, otherRight, budget) &&
    matches(graph, right, branch, otherLeft, budget)
  );
}

function numberSteps(
  graph: Graph,
  statements: readonly number[],
  live: Uint8Array,
  runs: readonly Run[],
): Steps {
  const stepOf = new Map<number, number>();
  const retiredAt = new Map<number, number>();
  const variables = new Set<number>();
  const runOfStep: Run[] = [];
  const assign = (inner: readonly number[], step: number): void => {
    for (const id of inner) {
      if (live[id] !== 1) continue;
      stepOf.set(id, step);
      const branch = graph.branches.get(id);
      if (branch === undefined) continue;
      assign(branch.taken, step);
      assign(branch.skipped, step);
    }
  };
  for (const run of runs) {
    const holderOf = new Map<number, number>();
    for (let position = run.start; position < run.end; position++) {
      const id = statements[position] ?? -1;
      if (live[id] !== 1) continue;
      const step = runOfStep.length;
      assign([id], step);
      const branch = graph.branches.get(id);
      if (branch === undefined) continue;
      for (const phi of branch.phis) {
        if (live[phi] !== 1) continue;
        const root = run.aliases.get(phi) ?? phi;
        const previous = holderOf.get(root);
        if (previous !== undefined) retiredAt.set(previous, step);
        holderOf.set(root, phi);
        stepOf.set(phi, step);
        variables.add(phi);
      }
      runOfStep.push(run);
    }
  }
  return { stepOf, retiredAt, runOfStep, variables };
}

function leaking(
  graph: Graph,
  steps: Steps,
  live: Uint8Array,
  outputs: readonly number[],
): Set<Run> {
  const { stepOf, retiredAt, runOfStep, variables } = steps;
  const rejected = new Set<Run>();
  const check = (value: number, user: number | undefined): void => {
    const defined = stepOf.get(value);
    if (defined === undefined) return;
    const retired = retiredAt.get(value);
    let visible = variables.has(value) || user === defined;
    if (retired !== undefined) visible = user !== undefined && user > defined && user <= retired;
    const run = runOfStep[defined];
    if (!visible && run !== undefined) rejected.add(run);
  };
  for (let id = 0; id < graph.size; id++) {
    if (live[id] !== 1 || graph.operations[id] === Node.phi) continue;
    const branch = graph.branches.get(id);
    const user = stepOf.get(id);
    if (branch === undefined) {
      for (const operand of operandsOf(graph, id)) check(operand, user);
      continue;
    }
    check(branch.condition, user);
    for (const phi of branch.phis) {
      if (live[phi] !== 1) continue;
      for (const operand of operandsOf(graph, phi)) check(operand, user);
    }
  }
  for (const output of outputs) check(output, undefined);
  return rejected;
}
