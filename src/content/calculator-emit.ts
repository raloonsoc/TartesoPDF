import { ByteWriter } from '../wasm/byte-writer.ts';
import type { FunctionDefinition } from '../wasm/function.ts';
import { EMPTY_BLOCK_TYPE, OPCODE } from '../wasm/opcodes.ts';
import type { Graph } from './calculator-graph.ts';
import { IMPORTS } from './calculator-instructions.ts';
import { Exit, type Item, type Layout, Storage } from './calculator-layout.ts';
import { emitCompute, emitStore, emitValue } from './calculator-values.ts';
import {
  type Addresses,
  type Body,
  constant,
  localFor,
  memory,
  op,
  RECORD,
  recordOffset,
  reprOf,
  slotAddress,
} from './calculator-writer.ts';

const MAX_MODULE_CODE_BYTES = 12 * 1024 * 1024;
const MAX_FUNCTION_BYTES = 4 * 1024 * 1024;

export function emitFunctions(
  graph: Graph,
  layout: Layout,
  addresses: Addresses,
  outputs: readonly number[],
  checkDeadline: () => void,
): FunctionDefinition[] {
  let total = 0;
  return layout.functions.map(({ items, exits }, position) => {
    checkDeadline();
    const body: Body = {
      graph,
      layout,
      addresses,
      out: new ByteWriter(Math.min(MAX_FUNCTION_BYTES, MAX_MODULE_CODE_BYTES - total)),
      locals: [],
      localOf: new Map(),
      scratch: new Map(),
      lane: 0,
    };
    emitItems(body, items, exits);
    if (position === 0) emitOutputs(body, outputs);
    if (exits) constant(body, 1, 'i32');
    const bytes = body.out.finish();
    total += bytes.length;
    return {
      name: `f${position}`,
      params: ['i32'],
      results: exits ? ['i32'] : [],
      locals: body.locals,
      body: () => [(emission) => emission.out.append(bytes)],
    };
  });
}

function emitOutputs(body: Body, outputs: readonly number[]): void {
  forEachLane(body, () => {
    outputs.forEach((output, position) => {
      op(body, OPCODE.localGet, RECORD);
      emitValue(body, output, 'f64');
      memory(body, OPCODE.f64Store, recordOffset(body, body.addresses.inputCount + position));
    });
  });
}

function emitItems(body: Body, items: readonly Item[], returns: boolean): void {
  for (const item of items) {
    if (item.kind === 'call') {
      op(body, OPCODE.localGet, RECORD);
      op(body, OPCODE.call, IMPORTS.length + item.target);
      if (!item.exits) continue;
      body.out.byte(OPCODE.i32Eqz);
      if (!returns) {
        op(body, OPCODE.brIf, 0);
        continue;
      }
      body.out.byte(OPCODE.if);
      body.out.byte(EMPTY_BLOCK_TYPE);
      constant(body, 0, 'i32');
      body.out.byte(OPCODE.return);
      body.out.byte(OPCODE.end);
      continue;
    }
    if (item.kind === 'run') {
      body.out.byte(OPCODE.block);
      body.out.byte(EMPTY_BLOCK_TYPE);
      emitItems(body, item.body, false);
      body.out.byte(OPCODE.end);
      continue;
    }
    if (item.kind === 'branch') {
      emitBranch(body, item, returns);
      continue;
    }
    const storage = body.layout.storage[item.id];
    if (storage !== Storage.local && storage !== Storage.slot) continue;
    forEachLane(body, () => emitStore(body, item.id, () => emitCompute(body, item.id)));
  }
}

function forEachLane(body: Body, emit: () => void): void {
  for (let lane = 0; lane < body.addresses.lanes; lane++) {
    body.lane = lane;
    emit();
  }
  body.lane = 0;
}

function emitBranch(body: Body, item: Extract<Item, { kind: 'branch' }>, returns: boolean): void {
  if (reprOf(body.graph, item.condition) === 'i32') {
    emitValue(body, item.condition, 'i32');
  } else {
    emitValue(body, item.condition, 'f64');
    constant(body, 0, 'f64');
    body.out.byte(OPCODE.f64Ne);
  }
  body.out.byte(OPCODE.if);
  body.out.byte(EMPTY_BLOCK_TYPE);
  emitItems(body, item.taken, false);
  emitCopies(body, item.phis, body.graph.left);
  body.out.byte(OPCODE.else);
  emitItems(body, item.skipped, false);
  if (item.exit !== Exit.later) emitCopies(body, item.phis, body.graph.right);
  if (item.exit !== Exit.none) {
    if (returns) {
      constant(body, 0, 'i32');
      body.out.byte(OPCODE.return);
    } else {
      op(body, OPCODE.br, 1);
    }
  }
  body.out.byte(OPCODE.end);
}

function emitCopies(body: Body, phis: readonly number[], sources: readonly number[]): void {
  if (phis.every((phi) => !body.layout.aliases.has(phi))) {
    for (const phi of phis) emitCopy(body, phi, sources[phi] ?? 0);
    return;
  }
  for (const phi of phis) {
    if (body.layout.storage[phi] === Storage.slot) constant(body, 0, 'i32');
    emitValue(body, sources[phi] ?? 0, reprOf(body.graph, phi));
  }
  for (let position = phis.length - 1; position >= 0; position--) {
    const phi = phis[position] ?? 0;
    const type = reprOf(body.graph, phi);
    if (body.layout.storage[phi] !== Storage.slot) {
      op(body, OPCODE.localSet, localFor(body, phi, type));
      continue;
    }
    memory(body, type === 'i32' ? OPCODE.i32Store : OPCODE.f64Store, slotAddress(body, phi));
  }
}

function emitCopy(body: Body, phi: number, source: number): void {
  const type = reprOf(body.graph, phi);
  emitStore(body, phi, () => {
    emitValue(body, source, type);
    return type;
  });
}
