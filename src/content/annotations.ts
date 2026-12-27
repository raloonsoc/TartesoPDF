import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { counterRotation, fitToRectangle, readRectangle } from './annotation-placement.ts';
import { nameEntry } from './annotation-values.ts';
import { type AppearancePass, selectAppearance } from './appearance-selection.ts';
import { readFormSettings } from './field-attributes.ts';
import { createFieldCache } from './field-cache.ts';
import { readFormGeometry } from './form-geometry.ts';
import { drawFormXObject } from './form-xobject.ts';
import { createGenerationBudget } from './generated-appearance.ts';
import { applyInitialColorSpace } from './default-color-spaces.ts';
import { createGraphicsState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import { isContentVisible, isStreamVisible } from './optional-content.ts';
import { addProblem } from './problem-report.ts';

const MAX_ANNOTATIONS_PER_PAGE = 10_000;
const ANNOTATION_WORK = 1024;
const INVISIBLE_FLAG = 1;
const HIDDEN_FLAG = 2;
const NO_ROTATE_FLAG = 16;
const NO_VIEW_FLAG = 32;
const STANDARD_SUBTYPES: ReadonlySet<string> = new Set(
  (
    'Text Link FreeText Line Square Circle Polygon PolyLine Highlight Underline Squiggly StrikeOut ' +
    'Stamp Caret Ink Popup FileAttachment Sound Movie Widget Screen PrinterMark TrapNet Watermark ' +
    '3D Redact'
  ).split(' '),
);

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
    settings: readFormSettings(context.document, context.recorder),
    cache: createFieldCache(),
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
  if (appearance === undefined || !isStreamVisible(context, appearance.stream)) return;
  const rectangle = appearance.rectangle ?? readRectangle(document, annotation);
  const geometry = readFormGeometry(document, appearance.stream, 'apariencia');
  const fitted = fitToRectangle(geometry, rectangle);
  if (fitted === undefined) return;
  const upright =
    nameEntry(document, annotation, 'Subtype') === 'Text' ||
    hasFlag(context, annotation, NO_ROTATE_FLAG);
  const placement = upright
    ? multiply(fitted, counterRotation(context.page.rotation, rectangle))
    : fitted;
  context.graphics = createGraphicsState(multiply(placement, pageMatrix));
  const { composite } = appearance;
  if (composite !== undefined) {
    context.graphics.fillAlpha = composite.alpha;
    context.graphics.strokeAlpha = composite.alpha;
    context.graphics.blendMode = composite.blendMode;
  }
  applyInitialColorSpace(document, geometry.resources ?? context.resources, context.graphics);
  drawFormXObject(context, appearance.stream, 'apariencia');
}

function isShown(context: InterpreterContext, annotation: PdfDictionary): boolean {
  const { document } = context;
  const subtype = nameEntry(document, annotation, 'Subtype') ?? '';
  if (subtype === 'Popup') return false;
  if (!STANDARD_SUBTYPES.has(subtype) && hasFlag(context, annotation, INVISIBLE_FLAG)) return false;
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
