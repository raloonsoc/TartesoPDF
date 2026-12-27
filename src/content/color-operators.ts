import { PdfError } from '../cos/pdf-error.ts';
import {
  BLACK_COLOR,
  type ColorSpaceResolution,
  colorComponentCount,
  colorFromComponents,
  resolveColorSpace,
  type SupportedColorSpace,
} from './color-space.ts';
import {
  type InterpreterContext,
  type OperatorHandler,
  readNumbers,
  wrongOperands,
} from './interpreter-context.ts';
import type { Operand } from './operand-parser.ts';
import { lastNameOperand } from './operator-reader.ts';
import { type ResolvedPattern, resolveNamedPattern } from './pattern.ts';
import { addProblem } from './problem-report.ts';

export const COLOR_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['g', deviceColorHandler('gray', false)],
  ['G', deviceColorHandler('gray', true)],
  ['rg', deviceColorHandler('rgb', false)],
  ['RG', deviceColorHandler('rgb', true)],
  ['k', deviceColorHandler('cmyk', false)],
  ['K', deviceColorHandler('cmyk', true)],
  ['cs', selectColorSpaceHandler(false)],
  ['CS', selectColorSpaceHandler(true)],
  ['sc', colorComponentsHandler(false, false)],
  ['SC', colorComponentsHandler(true, false)],
  ['scn', colorComponentsHandler(false, true)],
  ['SCN', colorComponentsHandler(true, true)],
];

function deviceColorHandler(space: SupportedColorSpace, stroke: boolean): OperatorHandler {
  return (context, operands, operator) => {
    if (rejectLockedColor(context)) return;
    if (!readNumbers(context, operands, colorComponentCount(space), operator)) return;
    const color = colorFromComponents(space, context.numbers);
    if (stroke) {
      context.graphics.strokeSpace = space;
      context.graphics.strokeColor = color;
      context.graphics.strokePattern = undefined;
      context.graphics.strokePatternBase = undefined;
    } else {
      context.graphics.fillSpace = space;
      context.graphics.fillColor = color;
      context.graphics.fillPattern = undefined;
      context.graphics.fillPatternBase = undefined;
    }
  };
}

function selectColorSpaceHandler(stroke: boolean): OperatorHandler {
  return (context, operands, operator) => {
    if (rejectLockedColor(context)) return;
    const name = lastNameOperand(operands);
    if (name === undefined) {
      wrongOperands(context, operator);
      return;
    }
    const resolution = resolveColorSpaceSafely(context, name, stroke);
    if (resolution === undefined) return;
    if (resolution.kind === 'unsupported') {
      addProblem(context.recorder, resolution.problem);
      setUnsupportedColorSpace(context, stroke);
      return;
    }
    if (resolution.kind === 'pattern') {
      if (stroke) {
        context.graphics.strokeSpace = 'pattern';
        context.graphics.strokeColor = BLACK_COLOR;
        context.graphics.strokePattern = undefined;
        context.graphics.strokePatternBase = resolution.base;
      } else {
        context.graphics.fillSpace = 'pattern';
        context.graphics.fillColor = BLACK_COLOR;
        context.graphics.fillPattern = undefined;
        context.graphics.fillPatternBase = resolution.base;
      }
      return;
    }
    if (stroke) {
      context.graphics.strokeSpace = resolution.space;
      context.graphics.strokeColor = BLACK_COLOR;
      context.graphics.strokePattern = undefined;
      context.graphics.strokePatternBase = undefined;
    } else {
      context.graphics.fillSpace = resolution.space;
      context.graphics.fillColor = BLACK_COLOR;
      context.graphics.fillPattern = undefined;
      context.graphics.fillPatternBase = undefined;
    }
  };
}

function resolveColorSpaceSafely(
  context: InterpreterContext,
  name: string,
  stroke: boolean,
): ColorSpaceResolution | undefined {
  try {
    return resolveColorSpace(context.document, context.resources, name);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(context.recorder, error.message);
    setUnsupportedColorSpace(context, stroke);
    return undefined;
  }
}

function setUnsupportedColorSpace(context: InterpreterContext, stroke: boolean): void {
  if (stroke) {
    context.graphics.strokeSpace = 'unsupported';
    context.graphics.strokeColor = BLACK_COLOR;
    context.graphics.strokePattern = undefined;
    context.graphics.strokePatternBase = undefined;
  } else {
    context.graphics.fillSpace = 'unsupported';
    context.graphics.fillColor = BLACK_COLOR;
    context.graphics.fillPattern = undefined;
    context.graphics.fillPatternBase = undefined;
  }
}

function colorComponentsHandler(stroke: boolean, allowPattern: boolean): OperatorHandler {
  return (context, operands, operator) => {
    if (rejectLockedColor(context)) return;
    const space = stroke ? context.graphics.strokeSpace : context.graphics.fillSpace;
    if (space === 'unsupported') return;
    if (space === 'pattern') {
      if (!allowPattern) {
        wrongOperands(context, operator);
        return;
      }
      selectPattern(context, operands, stroke, operator);
      return;
    }
    if (!readNumbers(context, operands, colorComponentCount(space), operator)) return;
    const color = colorFromComponents(space, context.numbers);
    if (stroke) context.graphics.strokeColor = color;
    else context.graphics.fillColor = color;
  };
}

function selectPattern(
  context: InterpreterContext,
  operands: readonly Operand[],
  stroke: boolean,
  operator: string,
): void {
  const name = lastNameOperand(operands);
  if (name === undefined) {
    wrongOperands(context, operator);
    return;
  }
  let pattern: ResolvedPattern;
  try {
    pattern = resolveNamedPattern(context, name);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(context.recorder, error.message);
    setUnsupportedColorSpace(context, stroke);
    return;
  }
  let baseColor = BLACK_COLOR;
  if (pattern.kind === 'tiling' && pattern.paintType === 2) {
    const declaredBase = stroke
      ? context.graphics.strokePatternBase
      : context.graphics.fillPatternBase;
    let baseSpace = declaredBase;
    let components: number;
    if (baseSpace === undefined) {
      components = operands.length - 1;
      if (components === 1) baseSpace = 'gray';
      else if (components === 3) baseSpace = 'rgb';
      else if (components === 4) baseSpace = 'cmyk';
      else {
        wrongOperands(context, operator);
        return;
      }
    } else {
      components = colorComponentCount(baseSpace);
    }
    if (!readPatternComponents(context, operands, components)) {
      wrongOperands(context, operator);
      return;
    }
    baseColor = colorFromComponents(baseSpace, context.numbers);
  }
  const selection = {
    pattern,
    baseColor: pattern.kind === 'tiling' && pattern.paintType === 2 ? baseColor : undefined,
  };
  if (stroke) {
    context.graphics.strokePattern = selection;
    context.graphics.strokeColor = selection.baseColor ?? BLACK_COLOR;
  } else {
    context.graphics.fillPattern = selection;
    context.graphics.fillColor = selection.baseColor ?? BLACK_COLOR;
  }
}

function readPatternComponents(
  context: InterpreterContext,
  operands: readonly Operand[],
  count: number,
): boolean {
  const start = operands.length - 1 - count;
  if (start < 0) return false;
  for (let index = 0; index < count; index++) {
    const value = operands[start + index];
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    context.numbers[index] = value;
  }
  return true;
}

function rejectLockedColor(context: InterpreterContext): boolean {
  if (!context.colorLocked) return false;
  if (!context.lockedColorProblemReported) {
    context.lockedColorProblemReported = true;
    addProblem(context.recorder, 'Operador de color dentro de un patrón sin color');
  }
  return true;
}
