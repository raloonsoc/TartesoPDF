import type { ByteWriter } from '../wasm/byte-writer.ts';
import type { ValueType } from '../wasm/function.ts';
import { F64_ALIGNMENT, I32_ALIGNMENT, MISC_OPCODE, OPCODE } from '../wasm/opcodes.ts';
import type { Graph } from './calculator-graph.ts';
import type { Layout } from './calculator-layout.ts';

export const RECORD = 0;
export const VALUE_BYTES = 8;

export type Addresses = {
  readonly inputCount: number;
  readonly slotBase: number;
  readonly memoized: readonly string[];
  readonly lanes: number;
  readonly recordStride: number;
  readonly slotStride: number;
};

export type Body = {
  readonly graph: Graph;
  readonly layout: Layout;
  readonly addresses: Addresses;
  readonly out: ByteWriter;
  readonly locals: ValueType[];
  readonly localOf: Map<number, number>;
  readonly scratch: Map<string, number>;
  lane: number;
};

export function reprOf(graph: Graph, id: number): ValueType {
  return graph.fitsInt32(id) ? 'i32' : 'f64';
}

export function scratch(body: Body, name: string, type: ValueType): number {
  let local = body.scratch.get(name);
  if (local === undefined) {
    body.locals.push(type);
    local = body.locals.length;
    body.scratch.set(name, local);
  }
  return local;
}

export function op(body: Body, code: number, index: number): void {
  body.out.byte(code);
  body.out.unsigned(index);
}

export function memory(body: Body, code: number, offset: number): void {
  body.out.byte(code);
  const narrow = code === OPCODE.i32Load || code === OPCODE.i32Store;
  body.out.unsigned(narrow ? I32_ALIGNMENT : F64_ALIGNMENT);
  body.out.unsigned(offset);
}

export function constant(body: Body, value: number, type: ValueType): void {
  if (type === 'i32') {
    body.out.byte(OPCODE.i32Const);
    body.out.signed(value | 0);
    return;
  }
  body.out.byte(OPCODE.f64Const);
  body.out.float64(value);
}

export function convert(body: Body, from: ValueType, to: ValueType): void {
  if (from === to) return;
  if (to === 'f64') {
    body.out.byte(OPCODE.f64ConvertI32S);
    return;
  }
  body.out.byte(OPCODE.miscPrefix);
  body.out.unsigned(MISC_OPCODE.i32TruncSatF64S);
}

export function slotAddress(body: Body, id: number): number {
  const { slotBase, slotStride } = body.addresses;
  return slotBase + body.lane * slotStride + (body.layout.slotOf[id] ?? 0) * VALUE_BYTES;
}

export function recordOffset(body: Body, value: number): number {
  return body.lane * body.addresses.recordStride + value * VALUE_BYTES;
}

export function localFor(body: Body, id: number, type: ValueType): number {
  const root = body.layout.aliases.get(id) ?? id;
  const key = root * body.addresses.lanes + body.lane;
  let local = body.localOf.get(key);
  if (local === undefined) {
    body.locals.push(type);
    local = body.locals.length;
    body.localOf.set(key, local);
  }
  return local;
}
