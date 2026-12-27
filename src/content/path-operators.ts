import { paintsNothing } from './color-space.ts';
import {
  fillPaintFromState,
  strokePaintFromState,
  strokeStyleFromState,
} from './graphics-state.ts';
import {
  type InterpreterContext,
  type OperatorHandler,
  readNumbers,
} from './interpreter-context.ts';
import type { FillRule } from './draw-target.ts';
import { isHidden } from './marked-content.ts';
import type { Operand } from './operand-parser.ts';
import { fillPatternSource, strokePatternSource } from './paint-selection.ts';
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
  setPendingClip,
  takePath,
} from './path-builder.ts';

import { composesSingleObjects } from './text-knockout.ts';
import { fillTransfer, strokeTransfer, transferColor } from './transfer.ts';
const POINT_OPERANDS = 2;
const RECTANGLE_OPERANDS = 4;
const CURVE_V_OPERANDS = 4;
const CURVE_OPERANDS = 6;
const EMPTY_PATH: Path = { verbs: new Uint8Array(0), points: new Float64Array(0) };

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
  ['W', opClip],
  ['W*', opClipEvenOdd],
];

function opClip(context: InterpreterContext): void {
  setPendingClip(context.path, 'nonzero');
}

function opClipEvenOdd(context: InterpreterContext): void {
  setPendingClip(context.path, 'even-odd');
}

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
  if (context.path.pendingClip === undefined) {
    discardPath(context.path);
    return;
  }
  const clipRule = context.path.pendingClip;
  const path = takePath(context.path);
  applyPendingClip(context, path, clipRule);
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
  const clipRule = context.path.pendingClip;
  const path = takePath(context.path);
  if (path !== undefined) emitFill(context, path, rule);
  applyPendingClip(context, path, clipRule);
}

function paintStroke(context: InterpreterContext, close: boolean): void {
  if (close) closeSubpath(context.path);
  const clipRule = context.path.pendingClip;
  const path = takePath(context.path);
  if (path !== undefined) emitStroke(context, path);
  applyPendingClip(context, path, clipRule);
}

function paintFillStroke(context: InterpreterContext, rule: FillRule, close: boolean): void {
  if (close) closeSubpath(context.path);
  const clipRule = context.path.pendingClip;
  const path = takePath(context.path);
  if (path !== undefined) emitSingleObject(context, path, rule);
  applyPendingClip(context, path, clipRule);
}

function emitSingleObject(context: InterpreterContext, path: Path, rule: FillRule): void {
  const needsObject =
    composesSingleObjects(context) &&
    (fillPaintFromState(context.graphics) !== undefined ||
      strokePaintFromState(context.graphics) !== undefined);
  if (needsObject) context.target.beginObject?.();
  try {
    emitFill(context, path, rule);
    emitStroke(context, path);
  } finally {
    if (needsObject) context.target.endObject?.();
  }
}

function applyPendingClip(
  context: InterpreterContext,
  path: Path | undefined,
  rule: FillRule | undefined,
): void {
  if (rule === undefined) return;
  context.target.clipPath?.(path ?? EMPTY_PATH, rule, context.graphics.ctm);
}

function emitFill(context: InterpreterContext, path: Path, rule: FillRule): void {
  if (isHidden(context) || paintsNothing(context.graphics.fillSpace)) return;
  if (context.graphics.fillSpace.kind === 'pattern') {
    const source = fillPatternSource(context);
    if (source === undefined) return;
    context.target.fillPath(
      path,
      rule,
      context.graphics.ctm,
      transferColor(fillTransfer(context.graphics), context.graphics.fillColor),
      fillPaintFromState(context.graphics),
      source,
    );
    return;
  }
  context.target.fillPath(
    path,
    rule,
    context.graphics.ctm,
    transferColor(fillTransfer(context.graphics), context.graphics.fillColor),
    fillPaintFromState(context.graphics),
  );
}

function emitStroke(context: InterpreterContext, path: Path): void {
  if (isHidden(context) || paintsNothing(context.graphics.strokeSpace)) return;
  if (context.graphics.strokeSpace.kind === 'pattern') {
    const source = strokePatternSource(context);
    if (source === undefined) return;
    context.target.strokePath(
      path,
      strokeStyleFromState(context.graphics),
      context.graphics.ctm,
      transferColor(strokeTransfer(context.graphics), context.graphics.strokeColor),
      strokePaintFromState(context.graphics),
      source,
    );
    return;
  }
  context.target.strokePath(
    path,
    strokeStyleFromState(context.graphics),
    context.graphics.ctm,
    transferColor(strokeTransfer(context.graphics), context.graphics.strokeColor),
    strokePaintFromState(context.graphics),
  );
}
