import { declaredComponentCount } from './color-component-count.ts';
import { paintsNothing } from './color-space.ts';
import type { DrawImage, PaintState } from './draw-target.ts';
import { drawFormXObject, readXObjectSubtype } from './form-xobject.ts';
import { fillPaintFromState } from './graphics-state.ts';
import { loadInlineImage, loadPageImage, loadReplayedInlineImage } from './image-cache.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { findImageXObjectStream } from './image-xobject.ts';
import { isHidden } from './marked-content.ts';
import { isStreamVisible } from './optional-content.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import { lastNameOperand } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import { fillPatternSource } from './paint-selection.ts';
import { addProblem } from './problem-report.ts';
import { fillTransfer, hasSoftMask, transferColor, transferImage } from './transfer.ts';

export const IMAGE_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['Do', opDrawXObject],
  ['BI', opDrawInlineImage],
];

export function inlineColorComponents(
  context: InterpreterContext,
  colorSpace: PdfObject,
): number | undefined {
  return declaredComponentCount(context.document, context.resources, colorSpace);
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
  if (isHidden(context)) return;
  const stream = findImageXObjectStream(context.document, context.resources, name);
  if (!isStreamVisible(context, stream)) return;
  if (readXObjectSubtype(context.document, stream) === 'Form') {
    drawFormXObject(context, stream, name);
    return;
  }
  if (!context.drawImages) return;
  const image = loadPageImage(context.document, context.resources, name, context.imageState);
  const ownSoftMask = stream.dictionary.entries.has('SMask');
  paintImage(context, image, ownSoftMask, stream.dictionary);
}

function opDrawInlineImage(context: InterpreterContext, operands: readonly Operand[]): void {
  if (!context.drawImages || isHidden(context)) return;
  const [dictionary, data] = operands;
  if (dictionary === null || typeof dictionary !== 'object' || dictionary.kind !== 'dictionary') {
    return;
  }
  if (data === null || typeof data !== 'object' || data.kind !== 'string') return;
  const { document, resources, imageState } = context;
  const image = context.retainsInlineImages
    ? loadReplayedInlineImage(document, resources, data, dictionary, imageState)
    : loadInlineImage(
        document,
        resources,
        document.createInlineStream(dictionary, data.bytes),
        imageState,
      );
  paintImage(context, image, false, dictionary);
}

function paintImage(
  context: InterpreterContext,
  image: DrawImage,
  ownSoftMask: boolean,
  dictionary: PdfDictionary,
): void {
  const unitMatrix: Matrix = {
    a: 1 / image.width,
    b: 0,
    c: 0,
    d: -1 / image.height,
    e: 0,
    f: 1,
  };
  if (image.problem !== undefined) addProblem(context.recorder, image.problem);
  const matrix = multiply(unitMatrix, context.graphics.ctm);
  const state = fillPaintFromState(context.graphics);
  const paint =
    ownSoftMask && state?.softMask !== undefined ? { ...state, softMask: undefined } : state;
  if (image.format === 'stencil') {
    paintStencil(context, image, matrix, paint, dictionary);
    return;
  }
  if (context.colorLocked) return;
  context.target.drawImage(withTransfer(context, image, dictionary), matrix, paint);
}

function withTransfer(
  context: InterpreterContext,
  image: DrawImage,
  dictionary: PdfDictionary,
): DrawImage {
  const table = fillTransfer(context.graphics);
  if (table === undefined || hasSoftMask(context.document, dictionary)) return image;
  return transferImage(table, image);
}

function paintStencil(
  context: InterpreterContext,
  image: DrawImage,
  matrix: Matrix,
  paint: PaintState | undefined,
  dictionary: PdfDictionary,
): void {
  const { fillSpace } = context.graphics;
  if (paintsNothing(fillSpace)) return;
  const table = fillTransfer(context.graphics);
  const softened = table !== undefined && hasSoftMask(context.document, dictionary);
  const fillColor = transferColor(softened ? undefined : table, context.graphics.fillColor);
  if (fillSpace.kind !== 'pattern') {
    context.target.drawImage(image, matrix, paint, { color: fillColor });
    return;
  }
  const source = fillPatternSource(context);
  if (source === undefined) return;
  context.target.drawImage(image, matrix, paint, {
    color: fillColor,
    source: softened && source.kind === 'shading' ? { ...source, transfer: undefined } : source,
  });
}
