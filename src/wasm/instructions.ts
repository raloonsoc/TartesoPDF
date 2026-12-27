import type { ByteWriter } from './byte-writer.ts';
import { WasmError } from './wasm-error.ts';

export type Emission = {
  readonly out: ByteWriter;
  readonly functions: ReadonlyMap<string, number>;
  depth: number;
};

export type Node = (emission: Emission) => void;

export type Label = { depth: number };

export type Local = {
  readonly get: Node;
  set(value: Node): Node;
  tee(value: Node): Node;
};

export type Global = {
  readonly get: Node;
  set(value: Node): Node;
};

const BLOCK = 0x02;
const LOOP = 0x03;
const IF = 0x04;
const ELSE = 0x05;
const END = 0x0b;
const BR = 0x0c;
const BR_IF = 0x0d;
const RETURN = 0x0f;
const CALL = 0x10;
const SELECT = 0x1b;
const LOCAL_GET = 0x20;
const LOCAL_SET = 0x21;
const LOCAL_TEE = 0x22;
const GLOBAL_GET = 0x23;
const GLOBAL_SET = 0x24;
const I32_CONST = 0x41;
const F64_CONST = 0x44;
const EMPTY_TYPE = 0x40;
const MISC_PREFIX = 0xfc;
const VECTOR_PREFIX = 0xfd;
const TRUNC_SAT_F64_S = 0x02;
const MEMORY_COPY = 0x0a;
const MEMORY_FILL = 0x0b;
const BYTE_ALIGN = 0;
const WORD_ALIGN = 2;
const DOUBLE_ALIGN = 3;
const VECTOR_ALIGN = 4;
const V128_LOAD = 0x00;
const V128_STORE = 0x0b;
const I32X4_SPLAT = 0x11;

function emit(emission: Emission, nodes: readonly Node[]): void {
  for (const node of nodes) node(emission);
}

function operator(code: number): (...operands: readonly Node[]) => Node {
  return (...operands) =>
    (emission) => {
      emit(emission, operands);
      emission.out.byte(code);
    };
}

function indexed(code: number, index: number, operands: readonly Node[]): Node {
  return (emission) => {
    emit(emission, operands);
    emission.out.byte(code);
    emission.out.unsigned(index);
  };
}

function load(code: number, align: number): (address: Node, offset?: number) => Node {
  return (address, offset = 0) =>
    (emission) => {
      address(emission);
      emission.out.byte(code);
      emission.out.unsigned(align);
      emission.out.unsigned(offset);
    };
}

function store(code: number, align: number): (at: Node, value: Node, offset?: number) => Node {
  return (at, value, offset = 0) =>
    (emission) => {
      at(emission);
      value(emission);
      emission.out.byte(code);
      emission.out.unsigned(align);
      emission.out.unsigned(offset);
    };
}

export function localAt(index: number): Local {
  return {
    get: indexed(LOCAL_GET, index, []),
    set: (value) => indexed(LOCAL_SET, index, [value]),
    tee: (value) => indexed(LOCAL_TEE, index, [value]),
  };
}

export function globalAt(index: number): Global {
  return {
    get: indexed(GLOBAL_GET, index, []),
    set: (value) => indexed(GLOBAL_SET, index, [value]),
  };
}

export function call(name: string, operands: readonly Node[]): Node {
  return (emission) => {
    const index = emission.functions.get(name);
    if (index === undefined) throw new WasmError(`No existe la función ${name}`);
    indexed(CALL, index, operands)(emission);
  };
}

function structured(code: number, label: Label, body: readonly Node[]): Node {
  return (emission) => {
    label.depth = emission.depth;
    emission.out.byte(code);
    emission.out.byte(EMPTY_TYPE);
    emission.depth++;
    emit(emission, body);
    emission.depth--;
    emission.out.byte(END);
  };
}

export function block(body: (exit: Label) => readonly Node[]): Node {
  const label: Label = { depth: 0 };
  return structured(BLOCK, label, body(label));
}

export function loop(body: (again: Label) => readonly Node[]): Node {
  const label: Label = { depth: 0 };
  return structured(LOOP, label, body(label));
}

export function ifThen(
  condition: Node,
  then: readonly Node[],
  otherwise: readonly Node[] = [],
): Node {
  return (emission) => {
    condition(emission);
    emission.out.byte(IF);
    emission.out.byte(EMPTY_TYPE);
    emission.depth++;
    emit(emission, then);
    if (otherwise.length > 0) {
      emission.out.byte(ELSE);
      emit(emission, otherwise);
    }
    emission.depth--;
    emission.out.byte(END);
  };
}

function branch(code: number, label: Label, operands: readonly Node[]): Node {
  return (emission) => {
    emit(emission, operands);
    emission.out.byte(code);
    emission.out.unsigned(emission.depth - 1 - label.depth);
  };
}

export function br(label: Label): Node {
  return branch(BR, label, []);
}

export function brIf(label: Label, condition: Node): Node {
  return branch(BR_IF, label, [condition]);
}

export function ret(...values: readonly Node[]): Node {
  return operator(RETURN)(...values);
}

export function select(whenTrue: Node, whenFalse: Node, condition: Node): Node {
  return operator(SELECT)(whenTrue, whenFalse, condition);
}

export const i32 = {
  const:
    (value: number): Node =>
    (emission) => {
      emission.out.byte(I32_CONST);
      emission.out.signed(value);
    },
  eqz: operator(0x45),
  eq: operator(0x46),
  ne: operator(0x47),
  ltS: operator(0x48),
  gtS: operator(0x4a),
  leS: operator(0x4c),
  geS: operator(0x4e),
  add: operator(0x6a),
  sub: operator(0x6b),
  mul: operator(0x6c),
  and: operator(0x71),
  or: operator(0x72),
  xor: operator(0x73),
  shl: operator(0x74),
  shrS: operator(0x75),
  truncSatF64:
    (value: Node): Node =>
    (emission) => {
      value(emission);
      emission.out.byte(MISC_PREFIX);
      emission.out.unsigned(TRUNC_SAT_F64_S);
    },
  load: load(0x28, WORD_ALIGN),
  loadByte: load(0x2c, BYTE_ALIGN),
  loadUnsignedByte: load(0x2d, BYTE_ALIGN),
  store: store(0x36, WORD_ALIGN),
  storeByte: store(0x3a, BYTE_ALIGN),
};

export const f64 = {
  const:
    (value: number): Node =>
    (emission) => {
      emission.out.byte(F64_CONST);
      emission.out.float64(value);
    },
  eq: operator(0x61),
  ne: operator(0x62),
  lt: operator(0x63),
  gt: operator(0x64),
  le: operator(0x65),
  ge: operator(0x66),
  abs: operator(0x99),
  neg: operator(0x9a),
  ceil: operator(0x9b),
  floor: operator(0x9c),
  sqrt: operator(0x9f),
  add: operator(0xa0),
  sub: operator(0xa1),
  mul: operator(0xa2),
  div: operator(0xa3),
  min: operator(0xa4),
  max: operator(0xa5),
  convertI32: operator(0xb7),
  load: load(0x2b, DOUBLE_ALIGN),
  store: store(0x39, DOUBLE_ALIGN),
};

export const memory = {
  copy:
    (target: Node, source: Node, length: Node): Node =>
    (emission) => {
      emit(emission, [target, source, length]);
      emission.out.byte(MISC_PREFIX);
      emission.out.unsigned(MEMORY_COPY);
      emission.out.byte(0);
      emission.out.byte(0);
    },
  fill:
    (target: Node, value: Node, length: Node): Node =>
    (emission) => {
      emit(emission, [target, value, length]);
      emission.out.byte(MISC_PREFIX);
      emission.out.unsigned(MEMORY_FILL);
      emission.out.byte(0);
    },
};

function vectorOperator(code: number, operands: readonly Node[]): Node {
  return (emission) => {
    emit(emission, operands);
    emission.out.byte(VECTOR_PREFIX);
    emission.out.unsigned(code);
  };
}

export const vector = {
  load:
    (address: Node, offset = 0): Node =>
    (emission) => {
      vectorOperator(V128_LOAD, [address])(emission);
      emission.out.unsigned(VECTOR_ALIGN);
      emission.out.unsigned(offset);
    },
  store:
    (at: Node, value: Node, offset = 0): Node =>
    (emission) => {
      vectorOperator(V128_STORE, [at, value])(emission);
      emission.out.unsigned(VECTOR_ALIGN);
      emission.out.unsigned(offset);
    },
  splat32: (value: Node): Node => vectorOperator(I32X4_SPLAT, [value]),
};
