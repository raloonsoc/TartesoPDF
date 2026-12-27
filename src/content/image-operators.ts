import { declaredComponentCount } from './color-component-count.ts';
import { paintsNothing } from './color-space.ts';
import type { DrawImage, PaintState } from './draw-target.ts';
import { drawFormXObject, readXObjectSubtype } from './form-xobject.ts';
import { fillPaintFromState } from './graphics-state.ts';
import { loadInlineImage, loadPageImage, loadReplayedInlineImage } from './image-cache.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { findImageXObjectStream } from './image-xobject.ts';
import { softMaskEntry } from './image-mask.ts';
import { isHidden } from './marked-content.ts';
import { isStreamVisible } from './optional-content.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import { lastNameOperand } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import { fillPatternSource } from './paint-selection.ts';
import { addProblem } from './problem-report.ts';
import {
  carriesSoftMaskInData,
  fillTransfer,
  markTranslucentCell,
  transferColor,
  transferImage,
} from './transfer.ts';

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
  paintImage(context, image, stream.dictionary);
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
  paintImage(context, image, dictionary);
}

function paintImage(
  context: InterpreterContext,
  image: DrawImage,
  dictionary: PdfDictionary,
): void {
  const { extent = { left: 0, top: 0, width: image.width, height: image.height } } = image;
  const unitMatrix: Matrix = {
    a: 1 / extent.width,
    b: 0,
    c: 0,
    d: -1 / extent.height,
    e: 0 - extent.left / extent.width,
    f: 1 + extent.top / extent.height,
  };
  if (image.problem !== undefined) addProblem(context.recorder, image.problem);
  const matrix = multiply(unitMatrix, context.graphics.ctm);
  const ownSoftMask =
    image.format === 'stencil'
      ? image.coverage !== undefined
      : softMaskEntry(context.document, dictionary) !== undefined;
  const softened = ownSoftMask || carriesSoftMaskInData(context.document, dictionary);
  if (softened) markTranslucentCell(context.graphics);
  const state = fillPaintFromState(context.graphics);
  const paint =
    ownSoftMask && state?.softMask !== undefined ? { ...state, softMask: undefined } : state;
  if (image.format === 'stencil') {
    paintStencil(context, image, matrix, paint, softened);
    return;
  }
  if (context.colorLocked) return;
  context.target.drawImage(withTransfer(context, image, softened), matrix, paint);
}

function withTransfer(context: InterpreterContext, image: DrawImage, softened: boolean): DrawImage {
  const table = fillTransfer(context.graphics);
  if (table === undefined || softened) return image;
  return transferImage(table, image);
}

function paintStencil(
  context: InterpreterContext,
  image: DrawImage,
  matrix: Matrix,
  paint: PaintState | undefined,
  softened: boolean,
): void {
  const { fillSpace } = context.graphics;
  if (paintsNothing(fillSpace)) return;
  const table = fillTransfer(context.graphics);
  const fillColor = transferColor(softened ? undefined : table, context.graphics.fillColor);
  if (fillSpace.kind !== 'pattern') {
    context.target.drawImage(image, matrix, paint, { color: fillColor });
    return;
  }
  const source = fillPatternSource(context);
  if (source === undefined) return;
  context.target.drawImage(image, matrix, paint, {
    color: fillColor,
    source: softened ? { ...source, transfer: undefined } : source,
  });
}
