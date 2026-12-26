import { FontError } from './font-error.ts';
import type { OutlineBuilder } from './outline-builder.ts';

const MAX_OPERAND_STACK = 48;
const ABSOLUTE_VALUE_LIMIT = 1e9;

export type Type2State = {
  x: number;
  y: number;
  readonly builder: OutlineBuilder;
  readonly stack: number[];
  width: number;
  widthSeen: boolean;
  ended: boolean;
  operations: number;
  hints: number;
  readonly activeSubrs: Set<string>;
  readonly transient: number[];
  randomState: number;
};

export function checkFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || Math.abs(value) > ABSOLUTE_VALUE_LIMIT) {
    throw new FontError(`Valor ${label} fuera de rango en la charstring: ${value}`);
  }
  return value;
}

export function push(state: Type2State, value: number): void {
  if (state.stack.length >= MAX_OPERAND_STACK) {
    throw new FontError(`La pila de la charstring supera el tope de ${MAX_OPERAND_STACK}`);
  }
  state.stack.push(checkFinite(value, 'apilado'));
}

export function pop(state: Type2State): number {
  const value = state.stack.pop();
  if (value === undefined) throw new FontError('Falta un operando en la pila de la charstring');
  return value;
}

export function requireArguments(state: Type2State, minimum: number, multiple?: number): number[] {
  const values = state.stack.slice();
  if (values.length < minimum) {
    throw new FontError(
      `La charstring necesita al menos ${minimum} operandos y tiene ${values.length}`,
    );
  }
  if (multiple !== undefined && values.length % multiple !== 0) {
    throw new FontError(
      `La charstring tiene ${values.length} operandos y necesita un múltiplo de ${multiple}`,
    );
  }
  state.stack.length = 0;
  return values;
}

export function moveTo(state: Type2State, x: number, y: number): void {
  state.x = checkFinite(x, 'x');
  state.y = checkFinite(y, 'y');
  state.builder.moveTo(state.x, state.y);
}

export function lineTo(state: Type2State, dx: number, dy: number): void {
  state.x = checkFinite(state.x + dx, 'x');
  state.y = checkFinite(state.y + dy, 'y');
  state.builder.lineTo(state.x, state.y);
}

export function cubicRelative(
  state: Type2State,
  dx1: number,
  dy1: number,
  dx2: number,
  dy2: number,
  dx3: number,
  dy3: number,
): void {
  const control1X = checkFinite(state.x + dx1, 'x');
  const control1Y = checkFinite(state.y + dy1, 'y');
  const control2X = checkFinite(control1X + dx2, 'x');
  const control2Y = checkFinite(control1Y + dy2, 'y');
  const endX = checkFinite(control2X + dx3, 'x');
  const endY = checkFinite(control2Y + dy3, 'y');
  state.builder.cubicTo(control1X, control1Y, control2X, control2Y, endX, endY);
  state.x = endX;
  state.y = endY;
}
