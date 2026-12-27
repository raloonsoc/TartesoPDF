import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { counterRotation, fitToRectangle, readRectangle } from './annotation-placement.ts';
import { nameEntry } from './annotation-values.ts';
import { type AppearancePass, selectAppearance } from './appearance-selection.ts';
import { readFormSettings } from './field-attributes.ts';
import { readFormGeometry } from './form-geometry.ts';
import { drawFormXObject } from './form-xobject.ts';
import { createGenerationBudget } from './generated-appearance.ts';
import { createGraphicsState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import { isContentVisible, isStreamVisible } from './optional-content.ts';
import { addProblem } from './problem-report.ts';

const MAX_ANNOTATIONS_PER_PAGE = 10_000;
const ANNOTATION_WORK = 1024;
const HIDDEN_FLAG = 2;
const NO_ROTATE_FLAG = 16;
const NO_VIEW_FLAG = 32;

export function readAnnotations(context: InterpreterContext): readonly PdfObject[] {
  const entry = context.page.dictionary.entries.get('Annots');
  if (entry === undefined) return [];
  try {
    const value = context.document.resolve(entry);
    if (value === null || typeof value !== 'object' || value.kind !== 'array') return [];
    if (value.items.length <= MAX_ANNOTATIONS_PER_PAGE) return value.items;
    addProblem(
      context.recorder,
      `La página supera el tope de ${MAX_ANNOTATIONS_PER_PAGE} anotaciones`,
    );
    return value.items.slice(0, MAX_ANNOTATIONS_PER_PAGE);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(context.recorder, `No se pudo leer /Annots: ${error.message}`);
    return [];
  }
}

export function drawAnnotations(
  context: InterpreterContext,
  annotations: readonly PdfObject[],
  pageMatrix: Matrix,
): void {
  const pass: AppearancePass = {
    settings: readFormSettings(context.document),
    budget: createGenerationBudget(),
  };
  for (const item of annotations) {
    context.document.chargeWork(ANNOTATION_WORK);
    try {
      drawAnnotation(context, item, pageMatrix, pass);
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      addProblem(context.recorder, `No se pudo dibujar una anotación: ${error.message}`);
    }
  }
}

function drawAnnotation(
  context: InterpreterContext,
  item: PdfObject,
  pageMatrix: Matrix,
  pass: AppearancePass,
): void {
  const { document } = context;
  const resolved = document.resolve(item);
  if (resolved === null) return;
  const annotation = asDictionary(resolved);
  if (annotation === undefined) throw new PdfError('La anotación no es un diccionario');
  if (!isShown(context, annotation)) return;
  const appearance = selectAppearance(
    context,
    annotation,
    () => readRectangle(document, annotation),
    pass,
  );
  if (appearance === undefined || !isStreamVisible(context, appearance)) return;
  const rectangle = readRectangle(document, annotation);
  const geometry = readFormGeometry(document, appearance, 'apariencia');
  const fitted = fitToRectangle(geometry, rectangle);
  if (fitted === undefined) return;
  const placement = hasFlag(context, annotation, NO_ROTATE_FLAG)
    ? multiply(fitted, counterRotation(context.page.rotation, rectangle))
    : fitted;
  context.graphics = createGraphicsState(multiply(placement, pageMatrix));
  drawFormXObject(context, appearance, 'apariencia');
}

function isShown(context: InterpreterContext, annotation: PdfDictionary): boolean {
  const { document } = context;
  if (nameEntry(document, annotation, 'Subtype') === 'Popup') return false;
  if (hasFlag(context, annotation, HIDDEN_FLAG | NO_VIEW_FLAG)) return false;
  const membership = annotation.entries.get('OC');
  if (membership === undefined) return true;
  const content = asDictionary(document.resolve(membership));
  return content === undefined || isContentVisible(context, content);
}

function hasFlag(context: InterpreterContext, annotation: PdfDictionary, mask: number): boolean {
  const flags = context.document.resolve(annotation.entries.get('F') ?? null);
  return typeof flags === 'number' && (flags & mask) !== 0;
}
