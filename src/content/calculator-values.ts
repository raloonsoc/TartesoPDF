import type { ValueType } from '../wasm/function.ts';
import { OPCODE } from '../wasm/opcodes.ts';
import { Node } from './calculator-graph.ts';
import { emitOperation } from './calculator-instructions.ts';
import { Storage } from './calculator-layout.ts';
import {
  type Body,
  constant,
  convert,
  localFor,
  memory,
  op,
  RECORD,
  recordOffset,
  reprOf,
  scratch,
  slotAddress,
} from './calculator-writer.ts';

export function emitStore(body: Body, id: number, compute: () => ValueType): void {
  const type = reprOf(body.graph, id);
  const slot = body.layout.storage[id] === Storage.slot;
  if (slot) constant(body, 0, 'i32');
  convert(body, compute(), type);
  if (!slot) {
    op(body, OPCODE.localSet, localFor(body, id, type));
    return;
  }
  memory(body, type === 'i32' ? OPCODE.i32Store : OPCODE.f64Store, slotAddress(body, id));
}

export function emitValue(body: Body, id: number, wanted: ValueType): void {
  const operation = body.graph.operations[id];
  if (operation === Node.constant) {
    constant(body, body.graph.low[id] ?? 0, wanted);
    return;
  }
  if (operation === Node.input) {
    op(body, OPCODE.localGet, RECORD);
    memory(body, OPCODE.f64Load, recordOffset(body, body.graph.left[id] ?? 0));
    convert(body, 'f64', wanted);
    return;
  }
  const type = reprOf(body.graph, id);
  const storage = body.layout.storage[id];
  if (storage === Storage.inline) {
    convert(body, emitCompute(body, id), type);
  } else if (storage === Storage.slot) {
    constant(body, 0, 'i32');
    memory(body, type === 'i32' ? OPCODE.i32Load : OPCODE.f64Load, slotAddress(body, id));
  } else {
    op(body, OPCODE.localGet, localFor(body, id, type));
  }
  convert(body, type, wanted);
}

export function emitCompute(body: Body, id: number): ValueType {
  const type = emitOperation(body, id);
  if (body.graph.unchecked[id] !== true) return type;
  const value = scratch(body, 'checked', 'f64');
  op(body, OPCODE.localSet, value);
  op(body, OPCODE.localGet, value);
  constant(body, 0, 'f64');
  op(body, OPCODE.localGet, value);
  op(body, OPCODE.localGet, value);
  body.out.byte(OPCODE.f64Sub);
  constant(body, 0, 'f64');
  body.out.byte(OPCODE.f64Eq);
  body.out.byte(OPCODE.select);
  return type;
}
