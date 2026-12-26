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
import { lastNameOperand } from './operator-reader.ts';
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
  ['sc', colorComponentsHandler(false)],
  ['SC', colorComponentsHandler(true)],
  ['scn', colorComponentsHandler(false)],
  ['SCN', colorComponentsHandler(true)],
];

function deviceColorHandler(space: SupportedColorSpace, stroke: boolean): OperatorHandler {
  return (context, operands, operator) => {
    if (!readNumbers(context, operands, colorComponentCount(space), operator)) return;
    const color = colorFromComponents(space, context.numbers);
    if (stroke) {
      context.graphics.strokeSpace = space;
      context.graphics.strokeColor = color;
    } else {
      context.graphics.fillSpace = space;
      context.graphics.fillColor = color;
    }
  };
}

function selectColorSpaceHandler(stroke: boolean): OperatorHandler {
  return (context, operands, operator) => {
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
    if (stroke) {
      context.graphics.strokeSpace = resolution.space;
      context.graphics.strokeColor = BLACK_COLOR;
    } else {
      context.graphics.fillSpace = resolution.space;
      context.graphics.fillColor = BLACK_COLOR;
    }
  };
}

function resolveColorSpaceSafely(
  context: InterpreterContext,
  name: string,
  stroke: boolean,
): ColorSpaceResolution | undefined {
  try {
    return resolveColorSpace(context.document, context.page.resources, name);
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
  } else {
    context.graphics.fillSpace = 'unsupported';
    context.graphics.fillColor = BLACK_COLOR;
  }
}

function colorComponentsHandler(stroke: boolean): OperatorHandler {
  return (context, operands, operator) => {
    const space = stroke ? context.graphics.strokeSpace : context.graphics.fillSpace;
    if (space === 'unsupported') return;
    if (!readNumbers(context, operands, colorComponentCount(space), operator)) return;
    const color = colorFromComponents(space, context.numbers);
    if (stroke) context.graphics.strokeColor = color;
    else context.graphics.fillColor = color;
  };
}
