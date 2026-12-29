import { type Graph, Kind } from './calculator-graph.ts';
import { MAX_INTEGER, MIN_INTEGER } from './calculator-machine.ts';
import { Opcode } from './calculator-program.ts';

export enum Operation {
  move,
  finite,
  select,
  jumpIfNone,
  jumpIfAll,
  add,
  sub,
  mul,
  div,
  neg,
  abs,
  floor,
  ceiling,
  truncate,
  round,
  sqrt,
  toInteger,
  idiv,
  mod,
  and,
  or,
  xor,
  wideAnd,
  wideOr,
  wideXor,
  not,
  negate,
  shift,
  eq,
  ne,
  lt,
  le,
  sin,
  cos,
  ln,
  log,
  exp,
  atan,
  naturalAnd,
  naturalOr,
  naturalXor,
  naturalMod,
}

const DIRECT: ReadonlyMap<number, Operation> = new Map([
  [Opcode.add, Operation.add],
  [Opcode.sub, Operation.sub],
  [Opcode.mul, Operation.mul],
  [Opcode.div, Operation.div],
  [Opcode.neg, Operation.neg],
  [Opcode.abs, Operation.abs],
  [Opcode.floor, Operation.floor],
  [Opcode.ceiling, Operation.ceiling],
  [Opcode.truncate, Operation.truncate],
  [Opcode.round, Operation.round],
  [Opcode.sqrt, Operation.sqrt],
  [Opcode.cvr, Operation.move],
  [Opcode.cvi, Operation.toInteger],
  [Opcode.idiv, Operation.idiv],
  [Opcode.bitshift, Operation.shift],
  [Opcode.eq, Operation.eq],
  [Opcode.ne, Operation.ne],
  [Opcode.lt, Operation.lt],
  [Opcode.le, Operation.le],
  [Opcode.sin, Operation.sin],
  [Opcode.cos, Operation.cos],
  [Opcode.ln, Operation.ln],
  [Opcode.log, Operation.log],
  [Opcode.exp, Operation.exp],
  [Opcode.atan, Operation.atan],
]);

type LogicalOperation = {
  readonly natural: Operation;
  readonly narrow: Operation;
  readonly wide: Operation;
};

const LOGICAL: ReadonlyMap<number, LogicalOperation> = new Map([
  [Opcode.and, { natural: Operation.naturalAnd, narrow: Operation.and, wide: Operation.wideAnd }],
  [Opcode.or, { natural: Operation.naturalOr, narrow: Operation.or, wide: Operation.wideOr }],
  [Opcode.xor, { natural: Operation.naturalXor, narrow: Operation.xor, wide: Operation.wideXor }],
]);

export function operationOf(graph: Graph, id: number): Operation {
  const opcode = graph.operations[id] ?? -1;
  const left = graph.left[id] ?? 0;
  const direct = DIRECT.get(opcode);
  if (direct !== undefined) return direct;
  if (opcode === Opcode.not) {
    return graph.kinds[left] === Kind.boolean ? Operation.negate : Operation.not;
  }
  const right = graph.right[id] ?? 0;
  const natural = isNatural(graph, left) && isNatural(graph, right);
  if (opcode === Opcode.mod) {
    const divisor = graph.constantValue(right) ?? 0;
    return natural && graph.fitsInt32(left) && divisor > 0 ? Operation.naturalMod : Operation.mod;
  }
  const logical = LOGICAL.get(opcode);
  if (logical !== undefined) {
    if (natural) return logical.natural;
    const narrow = inIntegerRange(graph, left) && inIntegerRange(graph, right);
    return narrow ? logical.narrow : logical.wide;
  }
  throw new RangeError(`Operación de calculadora sin traducción: ${String(opcode)}`);
}

const ADDS_CHECK: ReadonlySet<Operation> = new Set([
  Operation.add,
  Operation.sub,
  Operation.mul,
  Operation.div,
]);

export function checksItself(operation: Operation): boolean {
  return ADDS_CHECK.has(operation);
}

const COMMUTATIVE: ReadonlySet<Operation> = new Set([
  Operation.add,
  Operation.mul,
  Operation.and,
  Operation.or,
  Operation.xor,
  Operation.wideAnd,
  Operation.wideOr,
  Operation.wideXor,
  Operation.eq,
  Operation.ne,
  Operation.naturalAnd,
  Operation.naturalOr,
  Operation.naturalXor,
]);

export function commutes(operation: Operation): boolean {
  return COMMUTATIVE.has(operation);
}

function isNatural(graph: Graph, id: number): boolean {
  return graph.integers[id] === true && (graph.low[id] ?? 0) >= 0 && inIntegerRange(graph, id);
}

function inIntegerRange(graph: Graph, id: number): boolean {
  return (graph.low[id] ?? 0) >= MIN_INTEGER && (graph.high[id] ?? 0) <= MAX_INTEGER;
}
