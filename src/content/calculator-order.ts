import { type Branch, type Graph, NONE, operandsOf } from './calculator-graph.ts';
import type { LoweredProgram } from './calculator-lowering.ts';
import { findRuns } from './calculator-runs.ts';

export type Step =
  | { readonly kind: 'value'; readonly id: number }
  | {
      readonly kind: 'jump';
      readonly condition: number;
      readonly unless: 'any' | 'missing';
      readonly target: Label;
    }
  | { readonly kind: 'merge'; readonly condition: number; readonly phis: readonly number[] }
  | { readonly kind: 'label'; readonly label: Label };

export type Label = { position: number };

export type Order = {
  readonly steps: readonly Step[];
  readonly live: Uint8Array;
  readonly liveCount: number;
  readonly aliases: ReadonlyMap<number, number>;
};

type Exit = {
  readonly first: number;
  readonly label: Label;
};

export function orderProgram(program: LoweredProgram): Order {
  const { graph, outputs } = program;
  const live = markLive(program);
  const steps: Step[] = [];
  const aliases = new Map<number, number>();
  const statements = program.statements.filter((id) => live[id] === 1);
  let position = 0;
  for (const run of findRuns(graph, statements, live, outputs)) {
    walk(graph, live, statements.slice(position, run.start), steps);
    for (const [phi, root] of run.aliases) aliases.set(phi, root);
    const members = statements.slice(run.start, run.end);
    const label: Label = { position: 0 };
    walk(graph, live, members, steps, { first: members[0] ?? NONE, label });
    steps.push({ kind: 'label', label });
    position = run.end;
  }
  walk(graph, live, statements.slice(position), steps);
  return { steps, live, liveCount: live.reduce((sum, flag) => sum + flag, 0), aliases };
}

function walk(
  graph: Graph,
  live: Uint8Array,
  statements: readonly number[],
  steps: Step[],
  exit?: Exit,
): void {
  for (const id of statements) {
    if (live[id] !== 1) continue;
    const branch = graph.branches.get(id);
    if (branch === undefined) steps.push({ kind: 'value', id });
    else walkBranch(graph, live, id, branch, steps, exit);
  }
}

function walkBranch(
  graph: Graph,
  live: Uint8Array,
  id: number,
  branch: Branch,
  steps: Step[],
  exit: Exit | undefined,
): void {
  const { condition } = branch;
  const phis = branch.phis.filter((phi) => live[phi] === 1);
  const taken = branch.taken.filter((statement) => live[statement] === 1);
  const skipped = branch.skipped.filter((statement) => live[statement] === 1);
  const later = exit !== undefined && exit.first !== id;
  if (later) {
    steps.push({ kind: 'jump', condition, unless: 'any', target: exit.label });
    walk(graph, live, taken, steps);
  } else if (taken.length > 0) {
    const label: Label = { position: 0 };
    steps.push({ kind: 'jump', condition, unless: 'any', target: label });
    walk(graph, live, taken, steps);
    steps.push({ kind: 'label', label });
  }
  if (skipped.length > 0) {
    const label: Label = { position: 0 };
    steps.push({ kind: 'jump', condition, unless: 'missing', target: label });
    walk(graph, live, skipped, steps);
    steps.push({ kind: 'label', label });
  }
  steps.push({ kind: 'merge', condition, phis });
  if (exit !== undefined && !later) {
    steps.push({ kind: 'jump', condition, unless: 'any', target: exit.label });
  }
}

function markLive(program: LoweredProgram): Uint8Array {
  const { graph } = program;
  const owner = new Map<number, number>();
  for (const [id, branch] of graph.branches) {
    for (const phi of branch.phis) owner.set(phi, id);
  }
  const live = new Uint8Array(graph.size);
  for (const output of program.outputs) live[output] = 1;
  for (let id = graph.size - 1; id >= 0; id--) {
    if (live[id] === 0) continue;
    for (const operand of operandsOf(graph, id)) live[operand] = 1;
    const branch = owner.get(id);
    if (branch !== undefined) live[branch] = 1;
  }
  return live;
}
