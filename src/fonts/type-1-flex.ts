import { FontError } from './font-error.ts';
import { type FlexPoint, finite, moveTo, type Type1State } from './type-1-state.ts';

const FLEX_POINT_COUNT = 7;
const FLEX_OTHER_SUBR = 0;
const FLEX_INIT_SUBR = 1;
const FLEX_STEP_SUBR = 2;
const ARG_LIMIT = 16;

function collectArguments(state: Type1State, count: number): number[] | undefined {
  const length = state.stack.length;
  if (length < count) return undefined;
  const values = state.stack.slice(length - count);
  state.stack.length = length - count;
  return values;
}

function flexArguments(raw: readonly number[]): number[] {
  return raw.slice(Math.max(0, raw.length - ARG_LIMIT));
}

function startFlex(state: Type1State): void {
  state.flex.active = true;
  state.flex.cursorX = state.x;
  state.flex.cursorY = state.y;
  state.flex.points.length = 0;
}

function finishFlex(state: Type1State, args: readonly number[]): void {
  const points = state.flex.points;
  if (points.length !== FLEX_POINT_COUNT) {
    throw new FontError(
      `El flex Type 1 necesita ${FLEX_POINT_COUNT} puntos y tiene ${points.length}`,
    );
  }
  const [reference, c1, c2, join, c4, c5, end] = points as [
    FlexPoint,
    FlexPoint,
    FlexPoint,
    FlexPoint,
    FlexPoint,
    FlexPoint,
    FlexPoint,
  ];
  void reference;
  const endX = args[1] ?? end.x;
  const endY = args[2] ?? end.y;
  if (!state.contourOpen) moveTo(state, state.x, state.y);
  state.builder.cubicTo(c1.x, c1.y, c2.x, c2.y, join.x, join.y);
  state.builder.cubicTo(c4.x, c4.y, c5.x, c5.y, endX, endY);
  state.x = finite(endX, 'x');
  state.y = finite(endY, 'y');
  state.flex.active = false;
  state.otherResults.push(endX, endY);
}

export function handleOtherSubr(state: Type1State, subrNumber: number, count: number): void {
  if (!Number.isInteger(count) || count < 0 || count > ARG_LIMIT) {
    throw new FontError(`Número de argumentos inválido para callothersubr: ${count}`);
  }
  const raw = collectArguments(state, count);
  if (raw === undefined) {
    throw new FontError('callothersubr necesita más operandos en la pila');
  }
  const args = flexArguments(raw);
  if (subrNumber === FLEX_INIT_SUBR && count === 0) {
    startFlex(state);
    return;
  }
  if (subrNumber === FLEX_STEP_SUBR && count === 0) return;
  if (subrNumber === FLEX_OTHER_SUBR && count === 3) {
    finishFlex(state, args);
    return;
  }
  for (const value of args) state.otherResults.push(value);
}

export function flexPoint(state: Type1State, dx: number, dy: number): void {
  state.flex.cursorX = finite(state.flex.cursorX + dx, 'x');
  state.flex.cursorY = finite(state.flex.cursorY + dy, 'y');
  state.flex.points.push({ x: state.flex.cursorX, y: state.flex.cursorY });
}
