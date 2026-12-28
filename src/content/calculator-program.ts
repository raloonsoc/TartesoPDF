import { PdfError } from '../cos/pdf-error.ts';

export enum Opcode {
  pushInteger,
  pushReal,
  pushBoolean,
  jump,
  jumpIfFalse,
  abs,
  add,
  and,
  atan,
  bitshift,
  ceiling,
  copy,
  cos,
  cvi,
  cvr,
  div,
  dup,
  eq,
  exch,
  exp,
  floor,
  ge,
  gt,
  idiv,
  index,
  le,
  ln,
  log,
  lt,
  mod,
  mul,
  ne,
  neg,
  not,
  or,
  pop,
  roll,
  round,
  sin,
  sqrt,
  sub,
  truncate,
  xor,
}

export type CalculatorProgram = {
  readonly codes: Uint8Array;
  readonly operands: Float64Array;
  readonly length: number;
};

export const MAX_CALCULATOR_BYTES = 8 * 1024 * 1024;
const MAX_CALCULATOR_INSTRUCTIONS = 1 << 21;
const MAX_CALCULATOR_NESTING = 64;
const MAX_INTEGER = 2 ** 31 - 1;
const MAX_TOKEN_LENGTH = 32;
const INITIAL_CAPACITY = 64;
const INTEGER_PATTERN = /^[+-]?\d+$/;
const NUMBER_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

const OPERATORS: ReadonlyMap<string, Opcode> = new Map([
  ['abs', Opcode.abs],
  ['add', Opcode.add],
  ['and', Opcode.and],
  ['atan', Opcode.atan],
  ['bitshift', Opcode.bitshift],
  ['ceiling', Opcode.ceiling],
  ['copy', Opcode.copy],
  ['cos', Opcode.cos],
  ['cvi', Opcode.cvi],
  ['cvr', Opcode.cvr],
  ['div', Opcode.div],
  ['dup', Opcode.dup],
  ['eq', Opcode.eq],
  ['exch', Opcode.exch],
  ['exp', Opcode.exp],
  ['floor', Opcode.floor],
  ['ge', Opcode.ge],
  ['gt', Opcode.gt],
  ['idiv', Opcode.idiv],
  ['index', Opcode.index],
  ['le', Opcode.le],
  ['ln', Opcode.ln],
  ['log', Opcode.log],
  ['lt', Opcode.lt],
  ['mod', Opcode.mod],
  ['mul', Opcode.mul],
  ['ne', Opcode.ne],
  ['neg', Opcode.neg],
  ['not', Opcode.not],
  ['or', Opcode.or],
  ['pop', Opcode.pop],
  ['roll', Opcode.roll],
  ['round', Opcode.round],
  ['sin', Opcode.sin],
  ['sqrt', Opcode.sqrt],
  ['sub', Opcode.sub],
  ['truncate', Opcode.truncate],
  ['xor', Opcode.xor],
]);

type Block = {
  readonly start: number;
  firstEnd: number | undefined;
  closed: number;
};

type Assembler = {
  codes: Uint8Array;
  operands: Float64Array;
  length: number;
  readonly blocks: Block[];
};

export function parseCalculatorProgram(bytes: Uint8Array): CalculatorProgram {
  const assembler: Assembler = {
    codes: new Uint8Array(INITIAL_CAPACITY),
    operands: new Float64Array(INITIAL_CAPACITY),
    length: 0,
    blocks: [],
  };
  const open: number[] = [];
  let position = skipBlank(bytes, 0);
  if (bytes[position] !== 0x7b) throw invalid('no empieza por una llave');
  position += 1;
  let depth = 1;
  while (depth > 0) {
    position = skipBlank(bytes, position);
    const byte = bytes[position];
    if (byte === undefined) throw invalid('está truncado');
    if (byte === 0x7b) {
      depth += 1;
      if (depth > MAX_CALCULATOR_NESTING) {
        throw invalid(`anida más de ${MAX_CALCULATOR_NESTING} llaves`);
      }
      open.push(openBlock(assembler));
      position += 1;
      continue;
    }
    if (byte === 0x7d) {
      depth -= 1;
      position += 1;
      if (depth > 0) closeBlock(assembler, open.pop() ?? 0);
      continue;
    }
    let end = position;
    while (end < bytes.length && !isDelimiter(bytes[end] ?? 0)) end += 1;
    if (end === position || end - position > MAX_TOKEN_LENGTH) {
      throw invalid('tiene un símbolo que no es válido');
    }
    const token = String.fromCharCode(...bytes.subarray(position, end));
    position = end;
    readToken(assembler, token);
  }
  if (skipBlank(bytes, position) < bytes.length) throw invalid('continúa tras la última llave');
  if (assembler.blocks.length > 0) throw invalid('tiene un bloque sin if ni ifelse');
  return { codes: assembler.codes, operands: assembler.operands, length: assembler.length };
}

function readToken(assembler: Assembler, token: string): void {
  if (token === 'if') {
    takeConditional(assembler);
    return;
  }
  if (token === 'ifelse') {
    takeAlternative(assembler);
    return;
  }
  const last = assembler.blocks.at(-1);
  if (last !== undefined && last.closed === assembler.length) {
    throw invalid('tiene un bloque sin if ni ifelse');
  }
  const operator = OPERATORS.get(token);
  if (operator !== undefined) {
    emit(assembler, operator, 0);
    return;
  }
  if (token === 'true' || token === 'false') {
    emit(assembler, Opcode.pushBoolean, token === 'true' ? 1 : 0);
    return;
  }
  if (!NUMBER_PATTERN.test(token)) throw invalid(`usa el operador desconocido «${token}»`);
  const value = Number(token);
  if (!Number.isFinite(value)) throw invalid(`tiene un número fuera de rango: ${token}`);
  const integer = INTEGER_PATTERN.test(token) && Math.abs(value) <= MAX_INTEGER;
  emit(assembler, integer ? Opcode.pushInteger : Opcode.pushReal, value);
}

function openBlock(assembler: Assembler): number {
  const start = assembler.length;
  emit(assembler, Opcode.jumpIfFalse, 0);
  return start;
}

function closeBlock(assembler: Assembler, start: number): void {
  const previous = assembler.blocks.at(-1);
  if (previous !== undefined && previous.start > start) {
    throw invalid('tiene un bloque sin if ni ifelse');
  }
  if (previous !== undefined && previous.firstEnd === undefined && previous.closed === start) {
    previous.firstEnd = previous.closed;
    previous.closed = assembler.length;
    return;
  }
  assembler.blocks.push({ start, firstEnd: undefined, closed: assembler.length });
}

function takeConditional(assembler: Assembler): void {
  const block = assembler.blocks.pop();
  if (block === undefined || block.firstEnd !== undefined || block.closed !== assembler.length) {
    throw invalid('usa if sin un único bloque delante');
  }
  assembler.operands[block.start] = assembler.length;
}

function takeAlternative(assembler: Assembler): void {
  const block = assembler.blocks.pop();
  if (block === undefined || block.firstEnd === undefined || block.closed !== assembler.length) {
    throw invalid('usa ifelse sin dos bloques delante');
  }
  assembler.operands[block.start] = block.firstEnd + 1;
  assembler.codes[block.firstEnd] = Opcode.jump;
  assembler.operands[block.firstEnd] = assembler.length;
}

function emit(assembler: Assembler, code: Opcode, operand: number): void {
  if (assembler.length >= MAX_CALCULATOR_INSTRUCTIONS) {
    throw invalid(`supera las ${MAX_CALCULATOR_INSTRUCTIONS} instrucciones`);
  }
  if (assembler.length === assembler.codes.length) {
    const codes = new Uint8Array(assembler.length * 2);
    codes.set(assembler.codes);
    const operands = new Float64Array(assembler.length * 2);
    operands.set(assembler.operands);
    assembler.codes = codes;
    assembler.operands = operands;
  }
  assembler.codes[assembler.length] = code;
  assembler.operands[assembler.length] = operand;
  assembler.length += 1;
}

function skipBlank(bytes: Uint8Array, start: number): number {
  let position = start;
  while (position < bytes.length) {
    const byte = bytes[position] ?? 0;
    if (byte === 0x25) {
      while (position < bytes.length && bytes[position] !== 0x0a && bytes[position] !== 0x0d) {
        position += 1;
      }
      continue;
    }
    if (!isSpace(byte)) break;
    position += 1;
  }
  return position;
}

function isSpace(byte: number): boolean {
  return (
    byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09 || byte === 0x0c || byte === 0
  );
}

function isDelimiter(byte: number): boolean {
  return isSpace(byte) || byte === 0x7b || byte === 0x7d || byte === 0x25;
}

function invalid(reason: string): PdfError {
  return new PdfError(`La función de tipo 4 ${reason}`);
}
