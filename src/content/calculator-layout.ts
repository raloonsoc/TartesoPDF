import { type Graph, Node, operandsOf } from './calculator-graph.ts';
import type { LoweredProgram } from './calculator-lowering.ts';
import { findRuns } from './calculator-runs.ts';

const CHUNK_SIZE = 4096;
const MAX_INLINE_DEPTH = 24;

export type Item =
  | { readonly kind: 'value'; readonly id: number }
  | { readonly kind: 'call'; readonly target: number; readonly exits: boolean }
  | { readonly kind: 'run'; readonly body: readonly Item[] }
  | {
      readonly kind: 'branch';
      readonly exit: Exit;
      readonly condition: number;
      readonly phis: readonly number[];
      readonly taken: readonly Item[];
      readonly skipped: readonly Item[];
    };

export enum Exit {
  none,
  first,
  later,
}

export type Chunk = {
  readonly items: readonly Item[];
  readonly exits: boolean;
};

export enum Storage {
  none,
  inline,
  local,
  slot,
}

export type Layout = {
  readonly functions: readonly Chunk[];
  readonly aliases: ReadonlyMap<number, number>;
  readonly storage: Uint8Array;
  readonly slotOf: Int32Array;
  readonly slotCount: number;
  readonly liveCount: number;
};

type Placement = {
  readonly graph: Graph;
  readonly live: Uint8Array;
  readonly home: Int32Array;
  readonly sizes: Map<number, number>;
  readonly functions: Chunk[];
  readonly aliases: Map<number, number>;
  readonly chunkSize: number;
};

export function layoutProgram(
  program: LoweredProgram,
  checkDeadline: () => void,
  lanes = 1,
): Layout {
  const graph = program.graph;
  const live = markLive(program);
  checkDeadline();
  const placement: Placement = {
    graph,
    live,
    home: new Int32Array(graph.size),
    sizes: new Map(),
    functions: [{ items: [], exits: false }],
    aliases: new Map(),
    chunkSize: Math.floor(CHUNK_SIZE / lanes),
  };
  const body = placeProgram(placement, program);
  placement.functions[0] = { items: body, exits: false };
  checkDeadline();
  return assignStorage(program, placement);
}

function markLive(program: LoweredProgram): Uint8Array {
  const graph = program.graph;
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

function placeProgram(placement: Placement, program: LoweredProgram): Item[] {
  const live = program.statements.filter((id) => placement.live[id] === 1);
  const items: Item[] = [];
  let position = 0;
  for (const run of findRuns(placement.graph, live, placement.live, program.outputs)) {
    items.push(...split(placement, live.slice(position, run.start), 0, Exit.none));
    for (const [phi, root] of run.aliases) placement.aliases.set(phi, root);
    const members = live.slice(run.start, run.end);
    items.push({ kind: 'run', body: split(placement, members, 0, Exit.later) });
    position = run.end;
  }
  items.push(...split(placement, live.slice(position), 0, Exit.none));
  return items;
}

function place(placement: Placement, statements: readonly number[], target: number): Item[] {
  const live = statements.filter((id) => placement.live[id] === 1);
  return split(placement, live, target, Exit.none);
}

function split(placement: Placement, live: readonly number[], target: number, exit: Exit): Item[] {
  let total = 0;
  for (const id of live) total += sizeOf(placement, id);
  const first = exit === Exit.none ? -1 : (live[0] ?? -1);
  const exitOf = (id: number): Exit => (id === first ? Exit.first : exit);
  if (total <= placement.chunkSize || live.length === 1) {
    return live.map((id) => placeStatement(placement, id, target, exitOf(id)));
  }
  const calls: Item[] = [];
  const exits = exit !== Exit.none;
  let start = 0;
  let size = 0;
  for (let position = 0; position <= live.length; position++) {
    const id = live[position];
    const next = id === undefined ? 0 : sizeOf(placement, id);
    const boundary = !exits || placement.graph.branches.has(live[position - 1] ?? -1);
    if (position > start && (id === undefined || (boundary && size + next > placement.chunkSize))) {
      const created = placement.functions.length;
      placement.functions.push({ items: [], exits });
      const items = live
        .slice(start, position)
        .map((statement) => placeStatement(placement, statement, created, exitOf(statement)));
      placement.functions[created] = { items, exits };
      calls.push({ kind: 'call', target: created, exits });
      start = position;
      size = 0;
    }
    size += next;
  }
  return calls;
}

function placeStatement(placement: Placement, id: number, target: number, exit: Exit): Item {
  placement.home[id] = target;
  const branch = placement.graph.branches.get(id);
  if (branch === undefined) return { kind: 'value', id };
  const phis = branch.phis.filter((phi) => placement.live[phi] === 1);
  for (const phi of phis) placement.home[phi] = target;
  return {
    kind: 'branch',
    exit,
    condition: branch.condition,
    phis,
    taken: place(placement, branch.taken, target),
    skipped: place(placement, branch.skipped, target),
  };
}

function sizeOf(placement: Placement, id: number): number {
  const branch = placement.graph.branches.get(id);
  if (branch === undefined) return 1;
  const known = placement.sizes.get(id);
  if (known !== undefined) return known;
  let size = 1;
  for (const phi of branch.phis) size += placement.live[phi] ?? 0;
  for (const statements of [branch.taken, branch.skipped]) {
    for (const statement of statements) {
      if (placement.live[statement] === 1) size += sizeOf(placement, statement);
    }
  }
  placement.sizes.set(id, size);
  return size;
}

function assignStorage(program: LoweredProgram, placement: Placement): Layout {
  const { graph, live, home } = placement;
  const uses = new Uint32Array(graph.size);
  const crossing = new Uint8Array(graph.size);
  const rootOf = (id: number): number => placement.aliases.get(id) ?? id;
  const use = (value: number, from: number): void => {
    uses[value] = (uses[value] ?? 0) + 1;
    if (home[value] !== from) crossing[rootOf(value)] = 1;
  };
  let liveCount = 0;
  for (let id = 0; id < graph.size; id++) {
    if (live[id] === 0) continue;
    liveCount++;
    const from = home[id] ?? 0;
    const branch = graph.branches.get(id);
    if (branch !== undefined) use(branch.condition, from);
    else for (const operand of operandsOf(graph, id)) use(operand, from);
    if (placement.aliases.has(id) && home[rootOf(id)] !== from) crossing[rootOf(id)] = 1;
  }
  for (const output of program.outputs) use(output, 0);
  const storage = new Uint8Array(graph.size);
  const slotOf = new Int32Array(graph.size);
  const depth = new Uint8Array(graph.size);
  let slotCount = 0;
  for (let id = 0; id < graph.size; id++) {
    const operation = graph.operations[id];
    if (live[id] === 0 || operation === Node.constant || operation === Node.input) continue;
    if (operation === Node.branch || placement.aliases.has(id)) continue;
    let height = 1;
    for (const operand of operandsOf(graph, id)) {
      if (operation !== Node.phi && storage[operand] === Storage.inline) {
        height = Math.max(height, (depth[operand] ?? 0) + 1);
      }
    }
    if (crossing[id] === 1) {
      storage[id] = Storage.slot;
      slotOf[id] = slotCount++;
    } else if (operation !== Node.phi && uses[id] === 1 && height <= MAX_INLINE_DEPTH) {
      storage[id] = Storage.inline;
      depth[id] = height;
    } else {
      storage[id] = Storage.local;
    }
  }
  for (const [phi, root] of placement.aliases) {
    storage[phi] = storage[root] ?? Storage.none;
    slotOf[phi] = slotOf[root] ?? 0;
  }
  const { functions, aliases } = placement;
  return { functions, aliases, storage, slotOf, slotCount, liveCount };
}
