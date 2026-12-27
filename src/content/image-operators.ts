import { resolveImageColorSpace } from './color-space.ts';
import type { DrawImage } from './draw-target.ts';
import { drawFormXObject, readXObjectSubtype } from './form-xobject.ts';
import { fillPaintFromState } from './graphics-state.ts';
import { loadInlineImage, loadPageImage } from './image-cache.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { PdfObject } from '../cos/objects.ts';
import { findImageXObjectStream } from './image-xobject.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import { lastNameOperand } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import { addProblem } from './problem-report.ts';

export const IMAGE_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['Do', opDrawXObject],
  ['BI', opDrawInlineImage],
];

export function inlineColorComponents(
  context: InterpreterContext,
  colorSpace: PdfObject,
): number | undefined {
  if (colorSpace !== null && typeof colorSpace === 'object' && colorSpace.kind === 'array') {
    const family = colorSpace.items[0];
    if (family !== null && typeof family === 'object' && family.kind === 'name') {
      if (family.value === 'Indexed') return 1;
    }
  }
  try {
    const resolved = resolveImageColorSpace(context.document, context.resources, colorSpace);
    return resolved.kind === 'supported' ? resolved.components : undefined;
  } catch (error) {
    if (error instanceof PdfError) return undefined;
    throw error;
  }
}

function opDrawXObject(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  const name = lastNameOperand(operands);
  if (name === undefined) {
    addProblem(context.recorder, `Operandos incorrectos para el operador ${operator}`);
    return;
  }
  const stream = findImageXObjectStream(context.document, context.resources, name);
  if (readXObjectSubtype(context.document, stream) === 'Form') {
    drawFormXObject(context, stream, name);
    return;
  }
  if (!context.drawImages) return;
  const image = loadPageImage(context.document, context.resources, name, context.imageState);
  paintImage(context, image, stream.dictionary.entries.has('SMask'));
}

function opDrawInlineImage(context: InterpreterContext, operands: readonly Operand[]): void {
  if (!context.drawImages) return;
  const [dictionary, data] = operands;
  if (dictionary === null || typeof dictionary !== 'object' || dictionary.kind !== 'dictionary') {
    return;
  }
  if (data === null || typeof data !== 'object' || data.kind !== 'string') return;
  const stream = context.document.createInlineStream(dictionary, data.bytes);
  const image = loadInlineImage(context.document, context.resources, stream, context.imageState);
  paintImage(context, image, false);
}

function paintImage(context: InterpreterContext, image: DrawImage, ownSoftMask: boolean): void {
  const unitMatrix: Matrix = {
    a: 1 / image.width,
    b: 0,
    c: 0,
    d: -1 / image.height,
    e: 0,
    f: 1,
  };
  const paint = fillPaintFromState(context.graphics);
  context.target.drawImage(
    image,
    multiply(unitMatrix, context.graphics.ctm),
    ownSoftMask && paint?.softMask !== undefined ? { ...paint, softMask: undefined } : paint,
  );
}
