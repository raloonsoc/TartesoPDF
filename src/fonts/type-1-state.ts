import { FontError } from './font-error.ts';
import type { OutlineBuilder } from './outline-builder.ts';

export const MAX_STACK = 48;
export const VALUE_LIMIT = 1e9;

export type FlexPoint = { x: number; y: number };

export type FlexState = {
  active: boolean;
  cursorX: number;
  cursorY: number;
  readonly points: FlexPoint[];
};

export type Type1State = {
  x: number;
  y: number;
  contourOpen: boolean;
  readonly builder: OutlineBuilder;
  readonly stack: number[];
  width: number;
  widthSeen: boolean;
  ended: boolean;
  operations: number;
  readonly activeSubrs: Set<number>;
  readonly otherResults: number[];
  readonly flex: FlexState;
};

export function createFlexState(): FlexState {
  return { active: false, cursorX: 0, cursorY: 0, points: [] };
}

export function finite(value: number, label: string): number {
  if (!Number.isFinite(value) || Math.abs(value) > VALUE_LIMIT) {
    throw new FontError(`Valor ${label} fuera de rango en la charstring Type 1: ${value}`);
  }
  return value;
}

export function push(state: Type1State, value: number): void {
  if (state.stack.length >= MAX_STACK) {
    throw new FontError(`La pila de la charstring Type 1 supera el tope de ${MAX_STACK}`);
  }
  state.stack.push(finite(value, 'apilado'));
}

export function pop(state: Type1State): number {
  const value = state.stack.pop();
  if (value === undefined) throw new FontError('Falta un operando en la pila Type 1');
  return value;
}

export function take(state: Type1State): number[] {
  const values = state.stack.slice();
  state.stack.length = 0;
  return values;
}

export function moveTo(state: Type1State, x: number, y: number): void {
  state.x = finite(x, 'x');
  state.y = finite(y, 'y');
  state.contourOpen = true;
  state.builder.moveTo(state.x, state.y);
}

export function lineTo(state: Type1State, dx: number, dy: number): void {
  if (!state.contourOpen) throw new FontError('Línea Type 1 sin moveto');
  state.x = finite(state.x + dx, 'x');
  state.y = finite(state.y + dy, 'y');
  state.builder.lineTo(state.x, state.y);
}
