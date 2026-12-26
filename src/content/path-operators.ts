import { strokeStyleFromState } from './graphics-state.ts';
import {
  type InterpreterContext,
  type OperatorHandler,
  readNumbers,
} from './interpreter-context.ts';
import type { FillRule } from './draw-target.ts';
import type { Operand } from './operand-parser.ts';
import type { Path } from './path.ts';
import {
  addRectangle,
  closeSubpath,
  cubicTo,
  cubicToV,
  cubicToY,
  discardPath,
  lineTo,
  moveTo,
  takePath,
} from './path-builder.ts';

const POINT_OPERANDS = 2;
const RECTANGLE_OPERANDS = 4;
const CURVE_V_OPERANDS = 4;
const CURVE_OPERANDS = 6;

export const PATH_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['m', opMove],
  ['l', opLine],
  ['c', opCubic],
  ['v', opCubicV],
  ['y', opCubicY],
  ['h', opClose],
  ['re', opRectangle],
  ['S', opStroke],
  ['s', opCloseStroke],
  ['f', opFill],
  ['F', opFill],
  ['f*', opFillEvenOdd],
  ['B', opFillStroke],
  ['B*', opFillStrokeEvenOdd],
  ['b', opCloseFillStroke],
  ['b*', opCloseFillStrokeEvenOdd],
  ['n', opEndPath],
  ['W', ignored],
  ['W*', ignored],
];

function ignored(): void {}

function opMove(context: InterpreterContext, operands: readonly Operand[], operator: string): void {
  if (!readNumbers(context, operands, POINT_OPERANDS, operator)) return;
  moveTo(context.path, context.numbers[0] ?? 0, context.numbers[1] ?? 0);
}

function opLine(context: InterpreterContext, operands: readonly Operand[], operator: string): void {
  if (!readNumbers(context, operands, POINT_OPERANDS, operator)) return;
  lineTo(context.path, context.numbers[0] ?? 0, context.numbers[1] ?? 0);
}

function opCubic(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, CURVE_OPERANDS, operator)) return;
  const numbers = context.numbers;
  cubicTo(
    context.path,
    numbers[0] ?? 0,
    numbers[1] ?? 0,
    numbers[2] ?? 0,
    numbers[3] ?? 0,
    numbers[4] ?? 0,
    numbers[5] ?? 0,
  );
}

function opCubicV(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, CURVE_V_OPERANDS, operator)) return;
  const numbers = context.numbers;
  cubicToV(context.path, numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 0);
}

function opCubicY(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, CURVE_V_OPERANDS, operator)) return;
  const numbers = context.numbers;
  cubicToY(context.path, numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 0);
}

function opClose(context: InterpreterContext): void {
  closeSubpath(context.path);
}

function opRectangle(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, RECTANGLE_OPERANDS, operator)) return;
  const numbers = context.numbers;
  addRectangle(context.path, numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 0);
}

function opEndPath(context: InterpreterContext): void {
  discardPath(context.path);
}

function opFill(context: InterpreterContext): void {
  paintFill(context, 'nonzero');
}

function opFillEvenOdd(context: InterpreterContext): void {
  paintFill(context, 'even-odd');
}

function opStroke(context: InterpreterContext): void {
  paintStroke(context, false);
}

function opCloseStroke(context: InterpreterContext): void {
  paintStroke(context, true);
}

function opFillStroke(context: InterpreterContext): void {
  paintFillStroke(context, 'nonzero', false);
}

function opFillStrokeEvenOdd(context: InterpreterContext): void {
  paintFillStroke(context, 'even-odd', false);
}

function opCloseFillStroke(context: InterpreterContext): void {
  paintFillStroke(context, 'nonzero', true);
}

function opCloseFillStrokeEvenOdd(context: InterpreterContext): void {
  paintFillStroke(context, 'even-odd', true);
}

function paintFill(context: InterpreterContext, rule: FillRule): void {
  const path = takePath(context.path);
  if (path === undefined) return;
  emitFill(context, path, rule);
}

function paintStroke(context: InterpreterContext, close: boolean): void {
  if (close) closeSubpath(context.path);
  const path = takePath(context.path);
  if (path === undefined) return;
  emitStroke(context, path);
}

function paintFillStroke(context: InterpreterContext, rule: FillRule, close: boolean): void {
  if (close) closeSubpath(context.path);
  const path = takePath(context.path);
  if (path === undefined) return;
  emitFill(context, path, rule);
  emitStroke(context, path);
}

function emitFill(context: InterpreterContext, path: Path, rule: FillRule): void {
  if (context.graphics.fillSpace === 'unsupported') return;
  context.target.fillPath(path, rule, context.graphics.ctm, context.graphics.fillColor);
}

function emitStroke(context: InterpreterContext, path: Path): void {
  if (context.graphics.strokeSpace === 'unsupported') return;
  context.target.strokePath(
    path,
    strokeStyleFromState(context.graphics),
    context.graphics.ctm,
    context.graphics.strokeColor,
  );
}
