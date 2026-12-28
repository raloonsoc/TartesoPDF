import type { ValueType } from '../wasm/function.ts';
import { MISC_OPCODE, OPCODE } from '../wasm/opcodes.ts';
import { Kind } from './calculator-graph.ts';
import { MAX_INTEGER, MIN_INTEGER } from './calculator-machine.ts';
import { Opcode } from './calculator-program.ts';
import { emitValue } from './calculator-values.ts';
import { type Body, constant, convert, op, reprOf, scratch } from './calculator-writer.ts';

export const IMPORTS = [
  { name: 'sin', params: ['f64'], results: ['f64'] },
  { name: 'cos', params: ['f64'], results: ['f64'] },
  { name: 'ln', params: ['f64'], results: ['f64'] },
  { name: 'log', params: ['f64'], results: ['f64'] },
  { name: 'exp', params: ['f64', 'f64'], results: ['f64'] },
  { name: 'atan', params: ['f64', 'f64'], results: ['f64'] },
  { name: 'toInt32', params: ['f64'], results: ['i32'] },
] as const;

export type ImportName = (typeof IMPORTS)[number]['name'];

const MAX_I64_MAGNITUDE = 2 ** 62;
const INTEGER_BITS = 32;

export function emitOperation(body: Body, id: number): ValueType {
  const graph = body.graph;
  const operation = graph.operations[id];
  const left = graph.left[id] ?? 0;
  const right = graph.right[id] ?? 0;
  const result = reprOf(graph, id);
  const integers = reprOf(graph, left) === 'i32' && (right < 0 || reprOf(graph, right) === 'i32');
  switch (operation) {
    case Opcode.add:
      if (integers && result === 'i32') return binary(body, id, 'i32', OPCODE.i32Add);
      return binary(body, id, 'f64', OPCODE.f64Add);
    case Opcode.sub:
      if (integers && result === 'i32') return binary(body, id, 'i32', OPCODE.i32Sub);
      return binary(body, id, 'f64', OPCODE.f64Sub);
    case Opcode.mul:
      if (integers && result === 'i32') return binary(body, id, 'i32', OPCODE.i32Mul);
      return binary(body, id, 'f64', OPCODE.f64Mul);
    case Opcode.neg:
      return unary(body, left, OPCODE.f64Neg);
    case Opcode.abs:
      return unary(body, left, OPCODE.f64Abs);
    case Opcode.floor:
      return unary(body, left, OPCODE.f64Floor);
    case Opcode.ceiling:
      return unary(body, left, OPCODE.f64Ceil);
    case Opcode.truncate:
      return unary(body, left, OPCODE.f64Trunc);
    case Opcode.sqrt:
      return unary(body, left, OPCODE.f64Sqrt);
    case Opcode.cvr:
      emitValue(body, left, 'f64');
      return 'f64';
    case Opcode.round:
      emitValue(body, left, 'f64');
      constant(body, 0.5, 'f64');
      body.out.byte(OPCODE.f64Add);
      body.out.byte(OPCODE.f64Floor);
      return 'f64';
    case Opcode.cvi:
      if (integers && result === 'i32') {
        emitValue(body, left, 'i32');
        return 'i32';
      }
      emitInteger(body, left);
      return 'f64';
    case Opcode.sin:
      return imported(body, 'sin', [left]);
    case Opcode.cos:
      return imported(body, 'cos', [left]);
    case Opcode.ln:
      return imported(body, 'ln', [left]);
    case Opcode.log:
      return imported(body, 'log', [left]);
    case Opcode.exp:
      return imported(body, 'exp', [left, right]);
    case Opcode.atan:
      return imported(body, 'atan', [left, right]);
    case Opcode.div:
      return division(body, left, right);
    case Opcode.idiv:
      return integerDivision(body, left, right);
    case Opcode.mod:
      return integers ? remainder32(body, left, right, result) : remainder(body, left, right);
    case Opcode.bitshift:
      return bitShift(body, left, right);
    case Opcode.not:
      if (graph.kinds[left] === Kind.boolean) {
        emitValue(body, left, 'i32');
        body.out.byte(OPCODE.i32Eqz);
        return 'i32';
      }
      emitWrapped(body, left);
      constant(body, -1, 'i32');
      body.out.byte(OPCODE.i32Xor);
      return 'i32';
    case Opcode.and:
      return bits(body, left, right, OPCODE.i32And);
    case Opcode.or:
      return bits(body, left, right, OPCODE.i32Or);
    case Opcode.xor:
      return bits(body, left, right, OPCODE.i32Xor);
    case Opcode.eq:
      return compare(body, id, integers, OPCODE.i32Eq, OPCODE.f64Eq);
    case Opcode.ne:
      return compare(body, id, integers, OPCODE.i32Ne, OPCODE.f64Ne);
    case Opcode.lt:
      return compare(body, id, integers, OPCODE.i32LtS, OPCODE.f64Lt);
    case Opcode.le:
      return compare(body, id, integers, OPCODE.i32LeS, OPCODE.f64Le);
    default:
      throw new RangeError(`Operación de calculadora sin traducción: ${String(operation)}`);
  }
}

function binary(body: Body, id: number, type: ValueType, code: number): ValueType {
  emitValue(body, body.graph.left[id] ?? 0, type);
  emitValue(body, body.graph.right[id] ?? 0, type);
  body.out.byte(code);
  return type;
}

function unary(body: Body, operand: number, code: number): ValueType {
  emitValue(body, operand, 'f64');
  body.out.byte(code);
  return 'f64';
}

function compare(
  body: Body,
  id: number,
  integers: boolean,
  integerCode: number,
  realCode: number,
): ValueType {
  binary(body, id, integers ? 'i32' : 'f64', integers ? integerCode : realCode);
  return 'i32';
}

function imported(body: Body, name: ImportName, operands: readonly number[]): ValueType {
  for (const operand of operands) emitValue(body, operand, 'f64');
  op(body, OPCODE.call, calleeOf(body, name));
  return 'f64';
}

function calleeOf(body: Body, name: ImportName): number {
  const memoized = body.addresses.memoized.indexOf(name);
  if (memoized >= 0) return IMPORTS.length + body.layout.functions.length + memoized;
  return IMPORTS.findIndex((entry) => entry.name === name);
}

function emitInteger(body: Body, id: number): void {
  emitValue(body, id, 'f64');
  if ((body.graph.low[id] ?? 0) < MIN_INTEGER || (body.graph.high[id] ?? 0) > MAX_INTEGER) {
    constant(body, MIN_INTEGER, 'f64');
    body.out.byte(OPCODE.f64Max);
    constant(body, MAX_INTEGER, 'f64');
    body.out.byte(OPCODE.f64Min);
  }
  if (body.graph.integers[id] !== true) body.out.byte(OPCODE.f64Trunc);
}

function emitSaturated(body: Body, id: number): void {
  if (reprOf(body.graph, id) === 'i32') {
    emitValue(body, id, 'i32');
    return;
  }
  emitValue(body, id, 'f64');
  body.out.byte(OPCODE.miscPrefix);
  body.out.unsigned(MISC_OPCODE.i32TruncSatF64S);
}

function emitWrapped(body: Body, id: number): void {
  if (reprOf(body.graph, id) === 'i32') {
    emitValue(body, id, 'i32');
    return;
  }
  emitValue(body, id, 'f64');
  const low = body.graph.low[id] ?? 0;
  const high = body.graph.high[id] ?? 0;
  if (low < -MAX_I64_MAGNITUDE || high > MAX_I64_MAGNITUDE) {
    op(
      body,
      OPCODE.call,
      IMPORTS.findIndex((entry) => entry.name === 'toInt32'),
    );
    return;
  }
  body.out.byte(OPCODE.miscPrefix);
  body.out.unsigned(MISC_OPCODE.i64TruncSatF64S);
  body.out.byte(OPCODE.i32WrapI64);
}

function bits(body: Body, left: number, right: number, code: number): ValueType {
  emitWrapped(body, left);
  emitWrapped(body, right);
  body.out.byte(code);
  return 'i32';
}

function division(body: Body, left: number, right: number): ValueType {
  const dividend = scratch(body, 'dividend', 'f64');
  const divisor = scratch(body, 'divisor', 'f64');
  emitValue(body, left, 'f64');
  emitValue(body, right, 'f64');
  op(body, OPCODE.localSet, divisor);
  op(body, OPCODE.localSet, dividend);
  constant(body, 0, 'f64');
  op(body, OPCODE.localGet, dividend);
  op(body, OPCODE.localGet, divisor);
  body.out.byte(OPCODE.f64Div);
  op(body, OPCODE.localGet, divisor);
  constant(body, 0, 'f64');
  body.out.byte(OPCODE.f64Eq);
  body.out.byte(OPCODE.select);
  return 'f64';
}

function integerPair(body: Body, left: number, right: number): [number, number] {
  const dividend = scratch(body, 'dividend', 'f64');
  const divisor = scratch(body, 'divisor', 'f64');
  emitInteger(body, left);
  emitInteger(body, right);
  op(body, OPCODE.localSet, divisor);
  op(body, OPCODE.localSet, dividend);
  return [dividend, divisor];
}

function integerDivision(body: Body, left: number, right: number): ValueType {
  const [dividend, divisor] = integerPair(body, left, right);
  constant(body, 0, 'f64');
  op(body, OPCODE.localGet, dividend);
  op(body, OPCODE.localGet, divisor);
  body.out.byte(OPCODE.f64Div);
  body.out.byte(OPCODE.f64Trunc);
  constant(body, MAX_INTEGER, 'f64');
  body.out.byte(OPCODE.f64Min);
  op(body, OPCODE.localGet, divisor);
  constant(body, 0, 'f64');
  body.out.byte(OPCODE.f64Eq);
  body.out.byte(OPCODE.select);
  return 'f64';
}

function remainder(body: Body, left: number, right: number): ValueType {
  const [dividend, divisor] = integerPair(body, left, right);
  constant(body, 0, 'f64');
  op(body, OPCODE.localGet, dividend);
  op(body, OPCODE.localGet, dividend);
  op(body, OPCODE.localGet, divisor);
  body.out.byte(OPCODE.f64Div);
  body.out.byte(OPCODE.f64Trunc);
  op(body, OPCODE.localGet, divisor);
  body.out.byte(OPCODE.f64Mul);
  body.out.byte(OPCODE.f64Sub);
  op(body, OPCODE.localGet, dividend);
  body.out.byte(OPCODE.f64Copysign);
  op(body, OPCODE.localGet, divisor);
  constant(body, 0, 'f64');
  body.out.byte(OPCODE.f64Eq);
  body.out.byte(OPCODE.select);
  return 'f64';
}

function remainder32(body: Body, left: number, right: number, result: ValueType): ValueType {
  const divisorValue = body.graph.constantValue(right);
  if (divisorValue !== undefined && divisorValue !== 0 && result === 'i32') {
    emitValue(body, left, 'i32');
    emitValue(body, right, 'i32');
    body.out.byte(OPCODE.i32RemS);
    return 'i32';
  }
  const dividend = scratch(body, 'dividend32', 'i32');
  const divisor = scratch(body, 'divisor32', 'i32');
  emitValue(body, left, 'i32');
  emitValue(body, right, 'i32');
  op(body, OPCODE.localSet, divisor);
  op(body, OPCODE.localSet, dividend);
  constant(body, 0, result);
  op(body, OPCODE.localGet, dividend);
  constant(body, 1, 'i32');
  op(body, OPCODE.localGet, divisor);
  op(body, OPCODE.localGet, divisor);
  body.out.byte(OPCODE.i32Eqz);
  body.out.byte(OPCODE.select);
  body.out.byte(OPCODE.i32RemS);
  convert(body, 'i32', result);
  if (result === 'f64') {
    op(body, OPCODE.localGet, dividend);
    convert(body, 'i32', 'f64');
    body.out.byte(OPCODE.f64Copysign);
  }
  op(body, OPCODE.localGet, divisor);
  body.out.byte(OPCODE.i32Eqz);
  body.out.byte(OPCODE.select);
  return result;
}

function bitShift(body: Body, left: number, right: number): ValueType {
  const fixed = body.graph.constantValue(right);
  if (fixed !== undefined) {
    const amount = Math.trunc(Math.min(Math.max(fixed, MIN_INTEGER), MAX_INTEGER));
    if (Math.abs(amount) >= INTEGER_BITS) {
      constant(body, 0, 'i32');
      return 'i32';
    }
    emitSaturated(body, left);
    constant(body, Math.abs(amount), 'i32');
    body.out.byte(amount >= 0 ? OPCODE.i32Shl : OPCODE.i32ShrU);
    return 'i32';
  }
  const value = scratch(body, 'shifted', 'i32');
  const amount = scratch(body, 'amount', 'i32');
  emitSaturated(body, left);
  emitSaturated(body, right);
  op(body, OPCODE.localSet, amount);
  op(body, OPCODE.localSet, value);
  op(body, OPCODE.localGet, value);
  op(body, OPCODE.localGet, amount);
  body.out.byte(OPCODE.i32Shl);
  op(body, OPCODE.localGet, value);
  constant(body, 0, 'i32');
  op(body, OPCODE.localGet, amount);
  body.out.byte(OPCODE.i32Sub);
  body.out.byte(OPCODE.i32ShrU);
  op(body, OPCODE.localGet, amount);
  constant(body, 0, 'i32');
  body.out.byte(OPCODE.i32GeS);
  body.out.byte(OPCODE.select);
  constant(body, 0, 'i32');
  op(body, OPCODE.localGet, amount);
  constant(body, INTEGER_BITS, 'i32');
  body.out.byte(OPCODE.i32LtS);
  op(body, OPCODE.localGet, amount);
  constant(body, 1 - INTEGER_BITS, 'i32');
  body.out.byte(OPCODE.i32GeS);
  body.out.byte(OPCODE.i32And);
  body.out.byte(OPCODE.select);
  return 'i32';
}
