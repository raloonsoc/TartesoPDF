import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { createGraphicsStateStack } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { IDENTITY, type Matrix, multiply } from './matrix.ts';
import { type Path, PathVerb } from './path.ts';
import { createPathState } from './path-builder.ts';
import { createTextObjectState } from './text-state.ts';

export const MAX_FORM_DEPTH = 64;
export const MAX_FORM_INVOCATIONS = 10_000;
export const MAX_FORM_BYTES = 64 * 1024 * 1024;

const MATRIX_OPERANDS = 6;
const BBOX_COORDINATES = 4;

type FormXObject = {
  readonly matrix: Matrix;
  readonly bbox: {
    readonly left: number;
    readonly bottom: number;
    readonly right: number;
    readonly top: number;
  };
  readonly resources: PdfDictionary | undefined;
};

export function readXObjectSubtype(document: CosDocument, stream: PdfStream): string | undefined {
  const entry = stream.dictionary.entries.get('Subtype');
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'name') return undefined;
  return value.value;
}

export function drawFormXObject(
  context: InterpreterContext,
  stream: PdfStream,
  name: string,
): void {
  const state = context.formState;
  if (state.active.has(stream)) {
    throw new PdfError(`Ciclo de anidamiento en el Form XObject /${name}`);
  }
  if (state.active.size >= MAX_FORM_DEPTH) {
    throw new PdfError(
      `El anidamiento de Form XObjects supera el tope de profundidad de ${MAX_FORM_DEPTH}`,
    );
  }
  if (state.invocations >= MAX_FORM_INVOCATIONS) {
    throw new PdfError(
      `La página supera el tope de ${MAX_FORM_INVOCATIONS} invocaciones de Form XObject`,
    );
  }
  state.invocations += 1;
  if (state.failed.has(stream)) throw new PdfError(`No se pudo leer el Form XObject /${name}`);
  const form = readFormXObject(context.document, stream, name);
  let bytes: Uint8Array;
  try {
    bytes = context.document.readStream(stream, MAX_FORM_BYTES - state.bytes);
  } catch (error) {
    if (error instanceof PdfError) state.failed.add(stream);
    throw error;
  }
  state.bytes += bytes.length;

  const localGraphics = {
    ...context.graphics,
    ctm: multiply(form.matrix, context.graphics.ctm),
  };
  const localStack = createGraphicsStateStack();
  const localPath = createPathState(context.recorder);
  const localText = createTextObjectState();
  localText.glyphCount = context.textObject.glyphCount;
  localText.glyphLimitReported = context.textObject.glyphLimitReported;
  const bboxPath = createBBoxPath(form.bbox);
  const parentGraphics = context.graphics;
  const parentStack = context.stack;
  const parentPath = context.path;
  const parentText = context.textObject;
  const parentResources = context.resources;
  const parentBxDepth = context.bxDepth;
  const guardClips =
    context.target.saveClip !== undefined && context.target.restoreClip !== undefined;
  if (guardClips) context.target.saveClip?.();

  try {
    context.graphics = localGraphics;
    context.stack = localStack;
    context.path = localPath;
    context.textObject = localText;
    context.resources = form.resources ?? parentResources;
    context.bxDepth = 0;
    state.active.add(stream);
    context.target.clipPath?.(bboxPath, 'nonzero', localGraphics.ctm);
    context.interpretContent(bytes);
  } finally {
    state.active.delete(stream);
    parentText.glyphCount = localText.glyphCount;
    parentText.glyphLimitReported = localText.glyphLimitReported;
    context.graphics = parentGraphics;
    context.stack = parentStack;
    context.path = parentPath;
    context.textObject = parentText;
    context.resources = parentResources;
    context.bxDepth = parentBxDepth;
    if (guardClips) {
      for (let index = 0; index < localStack.saved.length; index += 1) {
        context.target.restoreClip?.();
      }
      context.target.restoreClip?.();
    }
  }
}

function readFormXObject(document: CosDocument, stream: PdfStream, name: string): FormXObject {
  const dictionary = stream.dictionary;
  const bbox = readBBox(document, dictionary, name);
  const matrix = readMatrix(document, dictionary, name);
  const resources = readResources(document, dictionary, name);
  return { matrix, bbox, resources };
}

function readBBox(
  document: CosDocument,
  dictionary: PdfDictionary,
  name: string,
): FormXObject['bbox'] {
  const entry = dictionary.entries.get('BBox');
  if (entry === undefined) {
    throw new PdfError(`El Form XObject /${name} no tiene /BBox`);
  }
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError(`Se esperaba un array en /BBox del Form XObject /${name}`);
  }
  if (value.items.length !== BBOX_COORDINATES) {
    throw new PdfError(`/BBox del Form XObject /${name} debe tener cuatro coordenadas`);
  }
  const coordinates: number[] = [];
  for (const item of value.items) {
    const coordinate = document.resolve(item);
    if (typeof coordinate !== 'number' || !Number.isFinite(coordinate)) {
      throw new PdfError(`/BBox del Form XObject /${name} contiene una coordenada inválida`);
    }
    coordinates.push(coordinate);
  }
  const x1 = coordinates[0] ?? 0;
  const y1 = coordinates[1] ?? 0;
  const x2 = coordinates[2] ?? 0;
  const y2 = coordinates[3] ?? 0;
  return {
    left: Math.min(x1, x2),
    bottom: Math.min(y1, y2),
    right: Math.max(x1, x2),
    top: Math.max(y1, y2),
  };
}

function readMatrix(document: CosDocument, dictionary: PdfDictionary, name: string): Matrix {
  const entry = dictionary.entries.get('Matrix');
  if (entry === undefined) return IDENTITY;
  const value = document.resolve(entry);
  if (value === null) return IDENTITY;
  if (typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError(`Se esperaba un array en /Matrix del Form XObject /${name}`);
  }
  if (value.items.length !== MATRIX_OPERANDS) {
    throw new PdfError(`/Matrix del Form XObject /${name} debe tener seis valores`);
  }
  const numbers: number[] = [];
  for (const item of value.items) {
    const number = document.resolve(item);
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      throw new PdfError(`/Matrix del Form XObject /${name} contiene un valor inválido`);
    }
    numbers.push(number);
  }
  return {
    a: numbers[0] ?? 0,
    b: numbers[1] ?? 0,
    c: numbers[2] ?? 0,
    d: numbers[3] ?? 0,
    e: numbers[4] ?? 0,
    f: numbers[5] ?? 0,
  };
}

function readResources(
  document: CosDocument,
  dictionary: PdfDictionary,
  name: string,
): PdfDictionary | undefined {
  const entry = dictionary.entries.get('Resources');
  if (entry === undefined) return undefined;
  const value: PdfObject = document.resolve(entry);
  if (value === null) return undefined;
  const resources = asDictionary(value);
  if (resources === undefined) {
    throw new PdfError(`Se esperaba un diccionario en /Resources del Form XObject /${name}`);
  }
  return resources;
}

function createBBoxPath(bbox: FormXObject['bbox']): Path {
  return {
    verbs: Uint8Array.of(
      PathVerb.move,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.close,
    ),
    points: Float64Array.of(
      bbox.left,
      bbox.bottom,
      bbox.right,
      bbox.bottom,
      bbox.right,
      bbox.top,
      bbox.left,
      bbox.top,
    ),
  };
}
