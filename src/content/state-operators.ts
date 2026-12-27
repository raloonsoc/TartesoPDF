import { applyExtGState } from './extgstate.ts';
import { restoreGraphicsState, saveGraphicsState } from './graphics-state.ts';
import {
  type InterpreterContext,
  type OperatorHandler,
  readNumbers,
  wrongOperands,
} from './interpreter-context.ts';
import { invert, type Matrix, multiply } from './matrix.ts';
import { lastNameOperand } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import { type PathState, transformPath } from './path-builder.ts';
import { addProblem } from './problem-report.ts';

const MATRIX_OPERANDS = 6;
const LINE_STYLE_OPERANDS = 1;
const DASH_OPERANDS = 2;
const CAP_BUTT = 0;
const CAP_ROUND = 1;
const CAP_SQUARE = 2;
const JOIN_MITER = 0;
const JOIN_ROUND = 1;
const JOIN_BEVEL = 2;

export const STATE_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['q', opSave],
  ['Q', opRestore],
  ['cm', opConcatMatrix],
  ['w', opLineWidth],
  ['J', opLineCap],
  ['j', opLineJoin],
  ['M', opMiterLimit],
  ['d', opDash],
  ['i', opFlatness],
  ['ri', opRenderingIntent],
  ['gs', opExtGState],
];

function opSave(context: InterpreterContext): void {
  if (saveGraphicsState(context.stack, context.graphics)) context.target.saveClip?.();
}

function opRestore(context: InterpreterContext): void {
  const result = restoreGraphicsState(context.stack);
  if (result.kind === 'empty') {
    addProblem(context.recorder, 'Operador Q sin q correspondiente');
    return;
  }
  if (result.kind === 'overflow') return;
  context.target.restoreClip?.();
  const before = context.graphics.ctm;
  const after = result.state.ctm;
  context.document.chargeWork(context.path.builder.pointCount);
  adjustPathForCtmChange(context.path, before, after);
  context.graphics = result.state;
}

function adjustPathForCtmChange(path: PathState, before: Matrix, after: Matrix): void {
  if (!path.hasCurrentPoint) return;
  if (sameMatrix(before, after)) return;
  const inverse = invert(after);
  if (inverse === undefined) return;
  transformPath(path, multiply(before, inverse));
}

function sameMatrix(first: Matrix, second: Matrix): boolean {
  return (
    first.a === second.a &&
    first.b === second.b &&
    first.c === second.c &&
    first.d === second.d &&
    first.e === second.e &&
    first.f === second.f
  );
}

function opConcatMatrix(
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
  if (context.path.hasCurrentPoint) {
    const inverse = invert(matrix);
    if (inverse === undefined) {
      addProblem(context.recorder, 'Matriz singular en el operador cm en medio de un path');
    } else {
      context.document.chargeWork(context.path.builder.pointCount);
      transformPath(context.path, inverse);
    }
  }
  context.graphics.ctm = multiply(matrix, context.graphics.ctm);
}

function opLineWidth(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, LINE_STYLE_OPERANDS, operator)) return;
  const width = context.numbers[0] ?? 0;
  if (width < 0) {
    addProblem(context.recorder, 'Ancho de línea negativo en el operador w');
    return;
  }
  context.graphics.lineWidth = width;
}

function opLineCap(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, LINE_STYLE_OPERANDS, operator)) return;
  const value = context.numbers[0];
  switch (value) {
    case CAP_BUTT:
      context.graphics.lineCap = 'butt';
      return;
    case CAP_ROUND:
      context.graphics.lineCap = 'round';
      return;
    case CAP_SQUARE:
      context.graphics.lineCap = 'square';
      return;
    default:
      addProblem(context.recorder, 'Extremo de trazo inválido en el operador J');
  }
}

function opLineJoin(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, LINE_STYLE_OPERANDS, operator)) return;
  const value = context.numbers[0];
  switch (value) {
    case JOIN_MITER:
      context.graphics.lineJoin = 'miter';
      return;
    case JOIN_ROUND:
      context.graphics.lineJoin = 'round';
      return;
    case JOIN_BEVEL:
      context.graphics.lineJoin = 'bevel';
      return;
    default:
      addProblem(context.recorder, 'Unión de trazo inválida en el operador j');
  }
}

function opMiterLimit(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!readNumbers(context, operands, LINE_STYLE_OPERANDS, operator)) return;
  const limit = context.numbers[0] ?? 0;
  if (limit <= 0) {
    addProblem(context.recorder, 'Límite de inglete inválido en el operador M');
    return;
  }
  context.graphics.miterLimit = limit;
}

function opDash(context: InterpreterContext, operands: readonly Operand[], operator: string): void {
  const length = operands.length;
  if (length < DASH_OPERANDS) {
    wrongOperands(context, operator);
    return;
  }
  const phase = operands[length - 1];
  const pattern = operands[length - 2];
  if (
    typeof phase !== 'number' ||
    pattern === undefined ||
    pattern === null ||
    typeof pattern !== 'object' ||
    pattern.kind !== 'array'
  ) {
    wrongOperands(context, operator);
    return;
  }
  const lengths: number[] = [];
  for (const item of pattern.items) {
    if (typeof item !== 'number' || item < 0) {
      addProblem(context.recorder, 'Patrón de trazo discontinuo inválido en el operador d');
      return;
    }
    lengths.push(item);
  }
  context.graphics.dashLengths = lengths;
  context.graphics.dashPhase = phase;
}

function opFlatness(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  readNumbers(context, operands, LINE_STYLE_OPERANDS, operator);
}

function opRenderingIntent(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (lastNameOperand(operands) === undefined) wrongOperands(context, operator);
}

function opExtGState(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  const name = lastNameOperand(operands);
  if (name === undefined) {
    wrongOperands(context, operator);
    return;
  }
  applyExtGState(
    context.document,
    context.resources,
    name,
    context.graphics,
    context.recorder,
    context.fonts,
    context,
  );
}
