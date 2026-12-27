import { handleType2Arithmetic } from './type-2-arithmetic.ts';
import { handleCurve, handleFlex, handleLine } from './type-2-curves.ts';
import { BrokenCharstringError, FontError } from './font-error.ts';
import type { Outline } from './outline.ts';
import { OutlineBuilder } from './outline-builder.ts';
import { moveTo, pop, push, type Type2State as State } from './type-2-state.ts';

export type SeacOutlines = {
  readonly base: Outline;
  readonly accent: Outline;
};

export type Type2Context = {
  readonly localSubrs: readonly Uint8Array[];
  readonly globalSubrs: readonly Uint8Array[];
  readonly defaultWidthX: number;
  readonly nominalWidthX: number;
  readonly resolveSeac?: (baseCode: number, accentCode: number) => SeacOutlines | undefined;
};

export type CharstringResult = {
  readonly outline: Outline;
  readonly advanceWidth: number;
};

const MAX_SUBR_DEPTH = 32;

const MAX_OPERATIONS = 200_000;

const MAX_TRANSIENT_ARRAY = 32;

const NUMBER_SHORT_INT = 28;

const NUMBER_FIXED = 255;

const FIXED_DIVISOR = 65536;

function readNumber(
  bytes: Uint8Array,
  position: number,
): { value: number; next: number } | undefined {
  const b0 = bytes[position];
  if (b0 === undefined) return undefined;
  if (b0 >= 32 && b0 <= 246) return { value: b0 - 139, next: position + 1 };
  if (b0 >= 247 && b0 <= 250) {
    const b1 = bytes[position + 1];
    if (b1 === undefined) throw new FontError('Número Type 2 truncado');
    return { value: (b0 - 247) * 256 + b1 + 108, next: position + 2 };
  }
  if (b0 >= 251 && b0 <= 254) {
    const b1 = bytes[position + 1];
    if (b1 === undefined) throw new FontError('Número Type 2 truncado');
    return { value: -(b0 - 251) * 256 - b1 - 108, next: position + 2 };
  }
  if (b0 === NUMBER_SHORT_INT) {
    if (position + 3 > bytes.length) throw new FontError('Número Type 2 corto truncado');
    const raw = ((bytes[position + 1] ?? 0) << 8) | (bytes[position + 2] ?? 0);
    return { value: raw >= 0x8000 ? raw - 0x10000 : raw, next: position + 3 };
  }
  if (b0 === NUMBER_FIXED) {
    if (position + 5 > bytes.length) throw new FontError('Número Type 2 fijo truncado');
    const b1 = bytes[position + 1] ?? 0;
    const b2 = bytes[position + 2] ?? 0;
    const b3 = bytes[position + 3] ?? 0;
    const b4 = bytes[position + 4] ?? 0;
    const raw = (b1 << 24) | (b2 << 16) | (b3 << 8) | b4;
    return { value: raw / FIXED_DIVISOR, next: position + 5 };
  }
  return undefined;
}

function consumeWidth(state: State, context: Type2Context, normalLength: number): void {
  if (state.widthSeen) return;
  const extra = state.stack.length - normalLength;
  if (extra === 1) {
    const delta = state.stack.shift();
    if (delta === undefined) throw new FontError('Falta el ancho de la charstring');
    state.width = context.nominalWidthX + delta;
  } else if (extra > 1) {
    throw new FontError('Operandos sobrantes antes del primer operador de la charstring');
  }
  state.widthSeen = true;
}

function handleStem(state: State, context: Type2Context): void {
  let length = state.stack.length;
  if (!state.widthSeen && length % 2 === 1) {
    const delta = state.stack.shift();
    if (delta === undefined) throw new FontError('Falta el ancho de la charstring');
    state.width = context.nominalWidthX + delta;
    length--;
  }
  state.widthSeen = true;
  if (length % 2 !== 0) {
    throw new FontError('Los operadores de pistas necesitan un número par de operandos');
  }
  state.hints += length / 2;
  state.stack.length = 0;
}

function handleMask(
  state: State,
  context: Type2Context,
  bytes: Uint8Array,
  position: number,
): number {
  if (!state.widthSeen && state.stack.length % 2 === 1) {
    const delta = state.stack.shift();
    if (delta === undefined) throw new FontError('Falta el ancho de la charstring');
    state.width = context.nominalWidthX + delta;
  }
  state.widthSeen = true;
  if (state.stack.length % 2 !== 0) {
    throw new FontError('Las pistas implícitas de la máscara necesitan un número par');
  }
  state.hints += state.stack.length / 2;
  state.stack.length = 0;
  const maskLength = Math.ceil(state.hints / 8);
  if (position + maskLength > bytes.length) {
    throw new FontError(`Máscara de pistas truncada: faltan ${maskLength} bytes`);
  }
  return position + maskLength;
}

function handleMove(
  state: State,
  context: Type2Context,
  operator: 'rmoveto' | 'hmoveto' | 'vmoveto',
): void {
  const normal = operator === 'rmoveto' ? 2 : 1;
  if (state.widthSeen && state.stack.length === normal + 1) state.stack.shift();
  consumeWidth(state, context, normal);
  if (state.stack.length !== normal) {
    throw new FontError(`El operador ${operator} necesita ${normal} operandos`);
  }
  const first = state.stack[0] ?? 0;
  const second = state.stack[1] ?? 0;
  state.stack.length = 0;
  if (operator === 'rmoveto') moveTo(state, state.x + first, state.y + second);
  else if (operator === 'hmoveto') moveTo(state, state.x + first, state.y);
  else moveTo(state, state.x, state.y + first);
}

function handleEndchar(state: State, context: Type2Context): void {
  let operands = state.stack.slice();
  if (!state.widthSeen) {
    if (operands.length === 1) {
      const delta = operands[0] ?? 0;
      state.width = context.nominalWidthX + delta;
      operands = [];
    } else if (operands.length === 5) {
      const delta = operands[0] ?? 0;
      state.width = context.nominalWidthX + delta;
      operands = operands.slice(1);
    } else if (operands.length !== 0 && operands.length !== 4) {
      throw new FontError('endchar con un número inválido de operandos');
    }
  } else if (operands.length !== 0 && operands.length !== 4) {
    throw new FontError('endchar con un número inválido de operandos');
  }
  state.widthSeen = true;
  state.stack.length = 0;
  if (operands.length === 4) {
    const adx = operands[0] ?? 0;
    const ady = operands[1] ?? 0;
    const baseCode = Math.trunc(operands[2] ?? 0);
    const accentCode = Math.trunc(operands[3] ?? 0);
    const resolved = context.resolveSeac?.(baseCode, accentCode);
    if (resolved !== undefined) {
      state.builder.appendOutline(resolved.base);
      state.builder.appendOutline(resolved.accent, adx, ady);
    }
  }
  state.builder.closePath();
  state.ended = true;
}

function callSubr(
  state: State,
  context: Type2Context,
  subrs: readonly Uint8Array[],
  index: number,
  keyPrefix: string,
  depth: number,
): void {
  if (!Number.isInteger(index) || index < 0 || index >= subrs.length) {
    throw new FontError(`Subrutina Type 2 fuera de rango: ${index}`);
  }
  if (depth >= MAX_SUBR_DEPTH) {
    throw new FontError(`La recursión de subrutinas supera el tope de ${MAX_SUBR_DEPTH}`);
  }
  const key = `${keyPrefix}${index}`;
  if (state.activeSubrs.has(key)) throw new FontError(`Ciclo de subrutinas Type 2 en ${key}`);
  const bytes = subrs[index];
  if (bytes === undefined) throw new FontError(`Falta la subrutina Type 2 ${index}`);
  state.activeSubrs.add(key);
  try {
    execute(bytes, depth + 1, true, state, context);
  } finally {
    state.activeSubrs.delete(key);
  }
}

function bias(count: number): number {
  if (count < 1240) return 107;
  if (count < 33900) return 1131;
  return 32768;
}

function execute(
  bytes: Uint8Array,
  depth: number,
  isSubr: boolean,
  state: State,
  context: Type2Context,
): void {
  let position = 0;
  let returned = false;
  while (position < bytes.length && !state.ended && !returned) {
    state.operations++;
    if (state.operations > MAX_OPERATIONS) {
      throw new FontError(`La charstring supera el tope de ${MAX_OPERATIONS} operaciones`);
    }
    const byte = bytes[position] ?? 0;
    const number = readNumber(bytes, position);
    if (number !== undefined) {
      position = number.next;
      push(state, number.value);
      continue;
    }
    position++;
    switch (byte) {
      case 1:
      case 3:
      case 18:
      case 23:
        handleStem(state, context);
        break;
      case 4:
        handleMove(state, context, 'vmoveto');
        break;
      case 5:
        handleLine(state, 'rlineto');
        break;
      case 6:
        handleLine(state, 'hlineto');
        break;
      case 7:
        handleLine(state, 'vlineto');
        break;
      case 8:
      case 24:
      case 25:
      case 26:
      case 27:
      case 30:
      case 31:
        handleCurve(state, byte);
        break;
      case 10: {
        const index = pop(state) + bias(context.localSubrs.length);
        callSubr(state, context, context.localSubrs, index, 'l', depth);
        break;
      }
      case 11:
        if (!isSubr) throw new FontError('return fuera de una subrutina Type 2');
        returned = true;
        break;
      case 12: {
        const second = bytes[position];
        if (second === undefined) throw new FontError('Operador escapado Type 2 truncado');
        position++;
        handleEscape(state, second);
        break;
      }
      case 14:
        handleEndchar(state, context);
        break;
      case 19:
      case 20:
        position = handleMask(state, context, bytes, position);
        break;
      case 21:
        handleMove(state, context, 'rmoveto');
        break;
      case 22:
        handleMove(state, context, 'hmoveto');
        break;
      case 29: {
        const index = pop(state) + bias(context.globalSubrs.length);
        callSubr(state, context, context.globalSubrs, index, 'g', depth);
        break;
      }
      default:
        throw new FontError(`Operador Type 2 no admitido: ${byte}`);
    }
  }
  if (state.ended) return;
  if (isSubr && !returned) throw new FontError('Subrutina Type 2 sin return');
  if (!isSubr) throw new FontError('Charstring Type 2 sin endchar');
}

export function runType2Charstring(bytes: Uint8Array, context: Type2Context): CharstringResult {
  const state: State = {
    x: 0,
    y: 0,
    builder: new OutlineBuilder(),
    stack: [],
    width: context.defaultWidthX,
    widthSeen: false,
    ended: false,
    operations: 0,
    hints: 0,
    activeSubrs: new Set(),
    transient: new Array<number>(MAX_TRANSIENT_ARRAY).fill(0),
    randomState: 1,
  };
  try {
    execute(bytes, 0, false, state, context);
    if (!state.ended) throw new FontError('La charstring Type 2 terminó sin endchar');
  } catch (error) {
    if (!(error instanceof FontError && state.widthSeen)) throw error;
    throw new BrokenCharstringError(error.message, state.width);
  }
  return { outline: state.builder.finish(), advanceWidth: state.width };
}

function handleEscape(state: State, operator: number): void {
  if (operator >= 34 && operator <= 37) {
    handleFlex(state, operator - 34);
    return;
  }
  handleType2Arithmetic(state, operator);
}
