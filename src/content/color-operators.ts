import { PdfError } from '../cos/pdf-error.ts';
import { type DeviceName, selectedDeviceSpace } from './default-color-spaces.ts';
import type { Color } from './draw-target.ts';
import {
  type ActiveColorSpace,
  BLACK_COLOR,
  type ColorSpace,
  colorFromComponents,
  initialColor,
} from './color-space.ts';
import { type ColorSpaceResolution, resolveColorSpace } from './color-space-parse.ts';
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

const UNSUPPORTED: ActiveColorSpace = { kind: 'unsupported' };
const DEVICE_NAMES: ReadonlyMap<number, DeviceName> = new Map([
  [1, 'DeviceGray'],
  [3, 'DeviceRGB'],
  [4, 'DeviceCMYK'],
] as const);

export const COLOR_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['g', deviceColorHandler('DeviceGray', false)],
  ['G', deviceColorHandler('DeviceGray', true)],
  ['rg', deviceColorHandler('DeviceRGB', false)],
  ['RG', deviceColorHandler('DeviceRGB', true)],
  ['k', deviceColorHandler('DeviceCMYK', false)],
  ['K', deviceColorHandler('DeviceCMYK', true)],
  ['cs', selectColorSpaceHandler(false)],
  ['CS', selectColorSpaceHandler(true)],
  ['sc', colorComponentsHandler(false, false)],
  ['SC', colorComponentsHandler(true, false)],
  ['scn', colorComponentsHandler(false, true)],
  ['SCN', colorComponentsHandler(true, true)],
];

function deviceColorHandler(name: DeviceName, stroke: boolean): OperatorHandler {
  return (context, operands, operator) => {
    if (rejectLockedColor(context)) return;
    const space = selectedDeviceSpace(context.document, context.resources, name);
    if (!readNumbers(context, operands, space.components, operator)) return;
    setColorSpace(context, stroke, space, colorFromComponents(space, context.numbers));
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
      setColorSpace(context, stroke, UNSUPPORTED, BLACK_COLOR);
      return;
    }
    if (resolution.kind === 'pattern') {
      setColorSpace(context, stroke, resolution, BLACK_COLOR);
      return;
    }
    setColorSpace(context, stroke, resolution.space, initialColor(resolution.space));
  };
}

function resolveColorSpaceSafely(
  context: InterpreterContext,
  name: string,
  stroke: boolean,
): ColorSpaceResolution | undefined {
  try {
    return resolveColorSpace(context.document, context.resources, { kind: 'name', value: name });
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(context.recorder, error.message);
    setColorSpace(context, stroke, UNSUPPORTED, BLACK_COLOR);
    return undefined;
  }
}

function setColorSpace(
  context: InterpreterContext,
  stroke: boolean,
  space: ActiveColorSpace,
  color: Color,
): void {
  if (stroke) {
    context.graphics.strokeSpace = space;
    context.graphics.strokeColor = color;
    context.graphics.strokePattern = undefined;
  } else {
    context.graphics.fillSpace = space;
    context.graphics.fillColor = color;
    context.graphics.fillPattern = undefined;
  }
}

function colorComponentsHandler(stroke: boolean, allowPattern: boolean): OperatorHandler {
  return (context, operands, operator) => {
    if (rejectLockedColor(context)) return;
    const space = stroke ? context.graphics.strokeSpace : context.graphics.fillSpace;
    if (space.kind === 'unsupported') return;
    if (space.kind === 'pattern') {
      if (!allowPattern) {
        wrongOperands(context, operator);
        return;
      }
      selectPattern(context, operands, stroke, operator);
      return;
    }
    if (!readNumbers(context, operands, space.components, operator)) return;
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
    setColorSpace(context, stroke, UNSUPPORTED, BLACK_COLOR);
    return;
  }
  let baseColor = BLACK_COLOR;
  if (pattern.kind === 'tiling' && pattern.paintType === 2) {
    const active = stroke ? context.graphics.strokeSpace : context.graphics.fillSpace;
    const declaredBase = active.kind === 'pattern' ? active.base : undefined;
    const components = declaredBase?.components ?? operands.length - 1;
    const baseSpace = declaredBase ?? deviceSpaceWith(context, components);
    if (baseSpace === undefined) {
      wrongOperands(context, operator);
      return;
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

function deviceSpaceWith(context: InterpreterContext, components: number): ColorSpace | undefined {
  const name = DEVICE_NAMES.get(components);
  if (name === undefined) return undefined;
  return selectedDeviceSpace(context.document, context.resources, name);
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
