import type { PdfArray, PdfName, PdfObject, PdfString } from '../cos/objects.ts';
import {
  type InterpreterContext,
  type OperatorHandler,
  readNumbers,
  wrongOperands,
} from './interpreter-context.ts';
import { IDENTITY, type Matrix, multiply } from './matrix.ts';
import type { Operand } from './operand-parser.ts';
import {
  endTextKnockout,
  HORIZONTAL_SCALE_PERCENT,
  isTextRenderMode,
  translationMatrix,
} from './text-state.ts';
import { resetTextClipAccumulator, takeTextClipPath } from './text-clip.ts';
import { isStringOperand, showItems } from './text-show.ts';

const POSITION_OPERANDS = 2;
const MATRIX_OPERANDS = 6;
const SINGLE_OPERAND = 1;

export const TEXT_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['BT', opBeginText],
  ['ET', opEndText],
  ['Tf', opSelectFont],
  ['Td', opMoveLine],
  ['TD', opMoveLineAndLeading],
  ['Tm', opSetTextMatrix],
  ['T*', opNextLine],
  ['Tj', opShowString],
  ['TJ', opShowArray],
  ["'", opNextLineShow],
  ['"', opSetSpacingNextLineShow],
  ['Tc', opCharSpacing],
  ['Tw', opWordSpacing],
  ['Tz', opHorizontalScale],
  ['TL', opLeading],
  ['Ts', opRise],
  ['Tr', opRenderMode],
];

function opBeginText(context: InterpreterContext): void {
  resetTextClipAccumulator(context.textObject.clip);
  endTextKnockout(context.textObject, context.target);
  context.textObject.knockout = context.graphics.textKnockout;
  context.textObject.matrix = IDENTITY;
  context.textObject.lineMatrix = IDENTITY;
}

function opEndText(context: InterpreterContext): void {
  endTextKnockout(context.textObject, context.target);
  context.textObject.knockout = false;
  const clipPath = takeTextClipPath(context.textObject.clip);
  if (clipPath === undefined) return;
  context.target.clipPath?.(clipPath, 'nonzero', IDENTITY);
}

function opSelectFont(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  const length = operands.length;
  const size = operands[length - 1];
  const name = operands[length - 2];
  if (typeof size !== 'number' || !isNameOperand(name)) {
    wrongOperands(context, operator);
    return;
  }
  context.graphics.font = context.fonts.lookupResource(
    context.resources,
    name.value,
    context.recorder,
  );
  context.graphics.fontSize = size;
}

function opMoveLine(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, POSITION_OPERANDS, operator)) return;
  moveLine(context, context.numbers[0] ?? 0, context.numbers[1] ?? 0);
}

function opMoveLineAndLeading(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, POSITION_OPERANDS, operator)) return;
  const tx = context.numbers[0] ?? 0;
  const ty = context.numbers[1] ?? 0;
  moveLine(context, tx, ty);
  context.graphics.leading = -ty;
}

function opSetTextMatrix(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, MATRIX_OPERANDS, operator)) return;
  const numbers = context.numbers;
  const matrix: Matrix = {
    a: numbers[0] ?? 0,
    b: numbers[1] ?? 0,
    c: numbers[2] ?? 0,
    d: numbers[3] ?? 0,
    e: numbers[4] ?? 0,
    f: numbers[5] ?? 0,
  };
  context.textObject.matrix = matrix;
  context.textObject.lineMatrix = matrix;
}

function opNextLine(context: InterpreterContext): void {
  moveToNextLine(context);
}

function opShowString(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  const bytes = lastString(operands);
  if (bytes === undefined) {
    wrongOperands(context, operator);
    return;
  }
  showItems(context, [bytes]);
}

function opShowArray(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  const value = operands[operands.length - 1];
  if (!isArrayOperand(value) || !isValidShowArray(value)) {
    wrongOperands(context, operator);
    return;
  }
  showItems(context, value.items);
}

function opNextLineShow(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  const bytes = lastString(operands);
  if (bytes === undefined) {
    wrongOperands(context, operator);
    return;
  }
  moveToNextLine(context);
  showItems(context, [bytes]);
}

function opSetSpacingNextLineShow(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  const length = operands.length;
  const bytes = operands[length - 1];
  const charSpacing = operands[length - 2];
  const wordSpacing = operands[length - 3];
  if (
    !isStringOperand(bytes) ||
    typeof charSpacing !== 'number' ||
    typeof wordSpacing !== 'number'
  ) {
    wrongOperands(context, operator);
    return;
  }
  context.graphics.wordSpacing = wordSpacing;
  context.graphics.charSpacing = charSpacing;
  moveToNextLine(context);
  showItems(context, [bytes]);
}

function opCharSpacing(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, SINGLE_OPERAND, operator)) return;
  context.graphics.charSpacing = context.numbers[0] ?? 0;
}

function opWordSpacing(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, SINGLE_OPERAND, operator)) return;
  context.graphics.wordSpacing = context.numbers[0] ?? 0;
}

function opHorizontalScale(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, SINGLE_OPERAND, operator)) return;
  const percent = context.numbers[0] ?? 0;
  context.graphics.horizontalScale = percent / HORIZONTAL_SCALE_PERCENT;
}

function opLeading(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, SINGLE_OPERAND, operator)) return;
  context.graphics.leading = context.numbers[0] ?? 0;
}

function opRise(context: InterpreterContext, operands: readonly Operand[], operator: string): void {
  if (!readNumbers(context, operands, SINGLE_OPERAND, operator)) return;
  context.graphics.rise = context.numbers[0] ?? 0;
}

function opRenderMode(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, SINGLE_OPERAND, operator)) return;
  const value = context.numbers[0];
  if (value === undefined || !isTextRenderMode(value)) {
    wrongOperands(context, operator);
    return;
  }
  context.graphics.renderMode = value;
}

function moveLine(context: InterpreterContext, tx: number, ty: number): void {
  const lineMatrix = multiply(translationMatrix(tx, ty), context.textObject.lineMatrix);
  context.textObject.lineMatrix = lineMatrix;
  context.textObject.matrix = lineMatrix;
}

function moveToNextLine(context: InterpreterContext): void {
  moveLine(context, 0, -context.graphics.leading);
}

function isNameOperand(operand: PdfObject | undefined): operand is PdfName {
  return (
    operand !== undefined &&
    operand !== null &&
    typeof operand === 'object' &&
    operand.kind === 'name'
  );
}

function isArrayOperand(operand: PdfObject | undefined): operand is PdfArray {
  return (
    operand !== undefined &&
    operand !== null &&
    typeof operand === 'object' &&
    operand.kind === 'array'
  );
}

function lastString(operands: readonly Operand[]): PdfString | undefined {
  const value = operands[operands.length - 1];
  return isStringOperand(value) ? value : undefined;
}

function isValidShowArray(array: PdfArray): boolean {
  for (const item of array.items) {
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) return false;
      continue;
    }
    if (!isStringOperand(item)) return false;
  }
  return true;
}
