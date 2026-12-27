import { BrokenCharstringError, FontError } from './font-error.ts';
import type { Outline } from './outline.ts';
import { OutlineBuilder } from './outline-builder.ts';
import { flexPoint, handleOtherSubr } from './type-1-flex.ts';
import {
  createFlexState,
  finite,
  lineTo,
  moveTo,
  pop,
  push,
  take,
  type Type1State as State,
} from './type-1-state.ts';
import type { SeacOutlines } from './type-2-charstring.ts';

export type Type1Context = {
  readonly localSubrs: readonly Uint8Array[];
  readonly resolveSeac?: (baseCode: number, accentCode: number) => SeacOutlines | undefined;
};

export type Type1Result = {
  readonly outline: Outline;
  readonly advanceWidth: number;
};

const MAX_SUBR_DEPTH = 32;

const MAX_OPERATIONS = 200_000;

const NUMBER_ESCAPE = 255;

function signed32(bytes: Uint8Array, position: number): number {
  const b0 = bytes[position] ?? 0;
  const b1 = bytes[position + 1] ?? 0;
  const b2 = bytes[position + 2] ?? 0;
  const b3 = bytes[position + 3] ?? 0;
  return (b0 << 24) | (b1 << 16) | (b2 << 8) | b3;
}

function readNumber(
  bytes: Uint8Array,
  position: number,
): { value: number; next: number } | undefined {
  const b0 = bytes[position];
  if (b0 === undefined) return undefined;
  if (b0 >= 32 && b0 <= 246) return { value: b0 - 139, next: position + 1 };
  if (b0 >= 247 && b0 <= 250) {
    const b1 = bytes[position + 1];
    if (b1 === undefined) throw new FontError('Número Type 1 truncado');
    return { value: (b0 - 247) * 256 + b1 + 108, next: position + 2 };
  }
  if (b0 >= 251 && b0 <= 254) {
    const b1 = bytes[position + 1];
    if (b1 === undefined) throw new FontError('Número Type 1 truncado');
    return { value: -(b0 - 251) * 256 - b1 - 108, next: position + 2 };
  }
  if (b0 === NUMBER_ESCAPE) {
    if (position + 5 > bytes.length) throw new FontError('Número Type 1 de 32 bits truncado');
    return { value: signed32(bytes, position + 1), next: position + 5 };
  }
  return undefined;
}

function cubic(state: State, values: readonly number[]): void {
  if (!state.contourOpen) throw new FontError('Curva Type 1 sin moveto');
  const dx1 = values[0] ?? 0;
  const dy1 = values[1] ?? 0;
  const dx2 = values[2] ?? 0;
  const dy2 = values[3] ?? 0;
  const dx3 = values[4] ?? 0;
  const dy3 = values[5] ?? 0;
  const c1x = finite(state.x + dx1, 'x');
  const c1y = finite(state.y + dy1, 'y');
  const c2x = finite(c1x + dx2, 'x');
  const c2y = finite(c1y + dy2, 'y');
  const ex = finite(c2x + dx3, 'x');
  const ey = finite(c2y + dy3, 'y');
  state.builder.cubicTo(c1x, c1y, c2x, c2y, ex, ey);
  state.x = ex;
  state.y = ey;
}

function curveValues(values: readonly number[], offset = 0): readonly number[] {
  return values.slice(offset, offset + 6);
}

function handleCurve(state: State, operator: number): void {
  const values = take(state);
  if (operator === 8) {
    if (values.length < 6 || values.length % 6 !== 0) {
      throw new FontError('rrcurveto Type 1 necesita grupos de seis operandos');
    }
    for (let index = 0; index < values.length; index += 6) cubic(state, curveValues(values, index));
    return;
  }
  if (operator === 30 || operator === 31) {
    if (values.length < 4 || values.length % 4 > 1) {
      throw new FontError('vhcurveto/hvcurveto Type 1 necesita grupos de cuatro operandos');
    }
    let horizontal = operator === 31;
    const extraIndex = values.length % 4 === 1 ? values.length - 1 : -1;
    const groups = Math.floor(values.length / 4);
    for (let group = 0; group < groups; group++) {
      const base = group * 4;
      const last = group === groups - 1;
      const extra = last && extraIndex >= 0 ? (values[extraIndex] ?? 0) : 0;
      if (horizontal) {
        cubic(state, [
          values[base] ?? 0,
          0,
          values[base + 1] ?? 0,
          values[base + 2] ?? 0,
          last && extraIndex >= 0 ? extra : 0,
          values[base + 3] ?? 0,
        ]);
      } else {
        cubic(state, [
          0,
          values[base] ?? 0,
          values[base + 1] ?? 0,
          values[base + 2] ?? 0,
          values[base + 3] ?? 0,
          last && extraIndex >= 0 ? extra : 0,
        ]);
      }
      horizontal = !horizontal;
    }
    return;
  }
  throw new FontError(`Operador de curva Type 1 desconocido: ${operator}`);
}

function handleMove(state: State, values: readonly number[]): void {
  if (state.flex.active) {
    if (values.length === 2) flexPoint(state, values[0] ?? 0, values[1] ?? 0);
    else if (values.length === 1) {
      throw new FontError('Moveto horizontal/vertical dentro de un flex Type 1');
    } else throw new FontError('rmoveto Type 1 con un número inválido de operandos');
    return;
  }
  if (values.length !== 2) throw new FontError('rmoveto Type 1 necesita dos operandos');
  moveTo(state, state.x + (values[0] ?? 0), state.y + (values[1] ?? 0));
}

function handleAxisMove(state: State, dx: number | undefined, dy: number | undefined): void {
  if (state.flex.active) {
    flexPoint(state, dx ?? 0, dy ?? 0);
    return;
  }
  moveTo(state, state.x + (dx ?? 0), state.y + (dy ?? 0));
}

function handleHSBW(state: State, values: readonly number[]): void {
  if (values.length !== 2) throw new FontError('hsbw necesita dos operandos');
  state.width = values[1] ?? 0;
  state.widthSeen = true;
  state.x = finite(values[0] ?? 0, 'x');
  state.y = 0;
}

function handleSBW(state: State, values: readonly number[]): void {
  if (values.length !== 4) throw new FontError('sbw necesita cuatro operandos');
  state.width = values[2] ?? 0;
  state.widthSeen = true;
  state.x = finite(values[0] ?? 0, 'x');
  state.y = finite(values[1] ?? 0, 'y');
}

function resolveSeac(state: State, context: Type1Context, values: readonly number[]): void {
  if (values.length !== 5) throw new FontError('seac necesita cinco operandos');
  const asb = values[0] ?? 0;
  const adx = values[1] ?? 0;
  const ady = values[2] ?? 0;
  const baseCode = Math.trunc(values[3] ?? 0);
  const accentCode = Math.trunc(values[4] ?? 0);
  const resolved = context.resolveSeac?.(baseCode, accentCode);
  if (resolved === undefined) {
    throw new FontError(`seac Type 1 no resuelve los códigos ${baseCode} y ${accentCode}`);
  }
  state.builder.appendOutline(resolved.base);
  state.builder.appendOutline(resolved.accent, adx - asb, ady);
  state.ended = true;
}

function handleEscape(state: State, context: Type1Context, operator: number): void {
  switch (operator) {
    case 0:
      return;
    case 1:
    case 2:
      if (state.stack.length !== 6) {
        throw new FontError('Los operadores de pistas triples necesitan seis operandos');
      }
      state.stack.length = 0;
      return;
    case 6:
      resolveSeac(state, context, take(state));
      return;
    case 7:
      handleSBW(state, take(state));
      return;
    case 12: {
      const b = pop(state);
      const a = pop(state);
      if (b === 0) throw new FontError('División por cero en la charstring Type 1');
      push(state, a / b);
      return;
    }
    case 16: {
      const subrNumber = pop(state);
      const count = pop(state);
      handleOtherSubr(state, subrNumber, count);
      return;
    }
    case 17: {
      const value = state.otherResults.shift();
      if (value === undefined) throw new FontError('pop sin resultado de OtherSubrs');
      push(state, value);
      return;
    }
    case 33: {
      const y = pop(state);
      const x = pop(state);
      state.x = finite(x, 'x');
      state.y = finite(y, 'y');
      return;
    }
    default:
      throw new FontError(`Operador escapado Type 1 no admitido: 12 ${operator}`);
  }
}

function callSubr(state: State, context: Type1Context, index: number, depth: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= context.localSubrs.length) {
    throw new FontError(`Subrutina Type 1 fuera de rango: ${index}`);
  }
  if (depth >= MAX_SUBR_DEPTH) {
    throw new FontError(`La recursión de subrutinas Type 1 supera el tope de ${MAX_SUBR_DEPTH}`);
  }
  if (state.activeSubrs.has(index)) throw new FontError(`Ciclo de subrutinas Type 1 en ${index}`);
  const bytes = context.localSubrs[index];
  if (bytes === undefined) throw new FontError(`Falta la subrutina Type 1 ${index}`);
  state.activeSubrs.add(index);
  try {
    execute(bytes, depth + 1, true, state, context);
  } finally {
    state.activeSubrs.delete(index);
  }
}

function execute(
  bytes: Uint8Array,
  depth: number,
  isSubr: boolean,
  state: State,
  context: Type1Context,
): void {
  let position = 0;
  let returned = false;
  while (position < bytes.length && !state.ended && !returned) {
    state.operations++;
    if (state.operations > MAX_OPERATIONS) {
      throw new FontError(`La charstring Type 1 supera el tope de ${MAX_OPERATIONS} operaciones`);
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
      case 3: {
        if (state.stack.length % 2 !== 0) {
          throw new FontError('Los operadores de pistas Type 1 necesitan parejas de operandos');
        }
        state.stack.length = 0;
        break;
      }
      case 4: {
        const move = take(state);
        if (move.length !== 1) throw new FontError('vmoveto necesita un operando');
        handleAxisMove(state, undefined, move[0]);
        break;
      }
      case 5: {
        const values = take(state);
        if (values.length < 2 || values.length % 2 !== 0) {
          throw new FontError('rlineto Type 1 necesita parejas de operandos');
        }
        for (let index = 0; index < values.length; index += 2) {
          lineTo(state, values[index] ?? 0, values[index + 1] ?? 0);
        }
        break;
      }
      case 6: {
        const values = take(state);
        if (values.length !== 1) throw new FontError('hlineto Type 1 necesita un operando');
        lineTo(state, values[0] ?? 0, 0);
        break;
      }
      case 7: {
        const values = take(state);
        if (values.length !== 1) throw new FontError('vlineto Type 1 necesita un operando');
        lineTo(state, 0, values[0] ?? 0);
        break;
      }
      case 8:
      case 30:
      case 31:
        handleCurve(state, byte);
        break;
      case 9: {
        if (state.stack.length !== 0) throw new FontError('closepath no lleva operandos');
        state.builder.closePath();
        state.contourOpen = false;
        break;
      }
      case 10: {
        const index = pop(state);
        callSubr(state, context, index, depth);
        break;
      }
      case 11:
        if (!isSubr) throw new FontError('return fuera de una subrutina Type 1');
        returned = true;
        break;
      case 12: {
        const second = bytes[position];
        if (second === undefined) throw new FontError('Operador escapado Type 1 truncado');
        position++;
        handleEscape(state, context, second);
        break;
      }
      case 13:
        handleHSBW(state, take(state));
        break;
      case 14:
        state.stack.length = 0;
        state.builder.closePath();
        state.contourOpen = false;
        state.ended = true;
        break;
      case 21:
        handleMove(state, take(state));
        break;
      case 22: {
        const move = take(state);
        if (move.length !== 1) throw new FontError('hmoveto necesita un operando');
        handleAxisMove(state, move[0], undefined);
        break;
      }
      default:
        throw new FontError(`Operador Type 1 no admitido: ${byte}`);
    }
  }
  if (state.ended) return;
  if (isSubr && !returned) throw new FontError('Subrutina Type 1 sin return');
  if (!isSubr) throw new FontError('Charstring Type 1 sin endchar');
}

export function runType1Charstring(bytes: Uint8Array, context: Type1Context): Type1Result {
  const state: State = {
    x: 0,
    y: 0,
    contourOpen: false,
    builder: new OutlineBuilder(),
    stack: [],
    width: 0,
    widthSeen: false,
    ended: false,
    operations: 0,
    activeSubrs: new Set(),
    otherResults: [],
    flex: createFlexState(),
  };
  try {
    execute(bytes, 0, false, state, context);
    if (!state.ended) throw new FontError('La charstring Type 1 terminó sin endchar');
  } catch (error) {
    if (!(error instanceof FontError && state.widthSeen)) throw error;
    throw new BrokenCharstringError(error.message, state.width);
  }
  return { outline: state.builder.finish(), advanceWidth: state.width };
}
