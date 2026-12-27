import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { asDictionary, type Rotation } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { type FormGeometry, formDeviceBounds, readFormGeometry } from './form-geometry.ts';
import { drawFormXObject } from './form-xobject.ts';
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
const RECTANGLE_ITEMS = 4;
const QUARTER_TURNS: Readonly<Record<Rotation, readonly [number, number]>> = {
  0: [1, 0],
  90: [0, 1],
  180: [-1, 0],
  270: [0, -1],
};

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
  for (const item of annotations) {
    context.document.chargeWork(ANNOTATION_WORK);
    try {
      drawAnnotation(context, item, pageMatrix);
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      addProblem(context.recorder, `No se pudo dibujar una anotación: ${error.message}`);
    }
  }
}

function drawAnnotation(context: InterpreterContext, item: PdfObject, pageMatrix: Matrix): void {
  const { document } = context;
  const resolved = document.resolve(item);
  if (resolved === null) return;
  const annotation = asDictionary(resolved);
  if (annotation === undefined) throw new PdfError('La anotación no es un diccionario');
  if (!isShown(context, annotation)) return;
  const appearance = readAppearance(context, annotation);
  if (appearance === undefined || !isStreamVisible(context, appearance)) return;
  const rectangle = readRectangle(context, annotation);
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
  if (nameOf(context, annotation.entries.get('Subtype')) === 'Popup') return false;
  if (hasFlag(context, annotation, HIDDEN_FLAG | NO_VIEW_FLAG)) return false;
  const membership = annotation.entries.get('OC');
  if (membership === undefined) return true;
  const content = asDictionary(context.document.resolve(membership));
  return content === undefined || isContentVisible(context, content);
}

function hasFlag(context: InterpreterContext, annotation: PdfDictionary, mask: number): boolean {
  const flags = context.document.resolve(annotation.entries.get('F') ?? null);
  return typeof flags === 'number' && (flags & mask) !== 0;
}

function counterRotation(rotation: Rotation, rectangle: Placement): Matrix {
  const [cos, sin] = QUARTER_TURNS[rotation];
  const x = rectangle.left;
  const y = rectangle.bottom + rectangle.height;
  return {
    a: cos,
    b: sin,
    c: -sin,
    d: cos,
    e: x - x * cos + y * sin,
    f: y - x * sin - y * cos,
  };
}

function readAppearance(
  context: InterpreterContext,
  annotation: PdfDictionary,
): PdfStream | undefined {
  const { document } = context;
  const appearances = asDictionary(document.resolve(annotation.entries.get('AP') ?? null));
  const normal = document.resolve(appearances?.entries.get('N') ?? null);
  if (normal === null || typeof normal !== 'object') return undefined;
  if (normal.kind === 'stream') return normal;
  if (normal.kind !== 'dictionary') return undefined;
  const state = nameOf(context, annotation.entries.get('AS'));
  if (state === undefined) return undefined;
  const selected = document.resolve(normal.entries.get(state) ?? null);
  if (selected === null || typeof selected !== 'object' || selected.kind !== 'stream') {
    return undefined;
  }
  return selected;
}

type Placement = {
  readonly left: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
};

function readRectangle(context: InterpreterContext, annotation: PdfDictionary): Placement {
  const { document } = context;
  const value = document.resolve(annotation.entries.get('Rect') ?? null);
  const items = value !== null && typeof value === 'object' && value.kind === 'array';
  const numbers = items ? value.items.map((item) => document.resolve(item)) : [];
  const [x1, y1, x2, y2] = numbers;
  if (
    numbers.length !== RECTANGLE_ITEMS ||
    typeof x1 !== 'number' ||
    typeof y1 !== 'number' ||
    typeof x2 !== 'number' ||
    typeof y2 !== 'number'
  ) {
    throw new PdfError('La anotación no tiene un /Rect válido');
  }
  return {
    left: Math.min(x1, x2),
    bottom: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

function fitToRectangle(geometry: FormGeometry, rectangle: Placement): Matrix | undefined {
  const bounds = formDeviceBounds(geometry.bbox, geometry.matrix);
  const width = bounds === undefined ? 0 : bounds.right - bounds.left;
  const height = bounds === undefined ? 0 : bounds.bottom - bounds.top;
  if (bounds === undefined || !(width > 0) || !(height > 0)) return undefined;
  const a = rectangle.width / width;
  const d = rectangle.height / height;
  return {
    a,
    b: 0,
    c: 0,
    d,
    e: rectangle.left - bounds.left * a,
    f: rectangle.bottom - bounds.top * d,
  };
}

function nameOf(context: InterpreterContext, entry: PdfObject | undefined): string | undefined {
  const value = context.document.resolve(entry ?? null);
  if (value === null || typeof value !== 'object' || value.kind !== 'name') return undefined;
  return value.value;
}
