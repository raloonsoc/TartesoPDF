import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { DeviceBounds } from './draw-target.ts';
import { IDENTITY, type Matrix } from './matrix.ts';
import type { Path } from './path.ts';
import { PathVerb } from './path.ts';

export type FormBBox = {
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
  readonly top: number;
};

export type FormGeometry = {
  readonly matrix: Matrix;
  readonly bbox: FormBBox;
  readonly resources: PdfDictionary | undefined;
};

const MATRIX_OPERANDS = 6;
const BBOX_COORDINATES = 4;
const MIN_EXACT_CLIP_SIDE = 2;

export function readFormGeometry(
  document: CosDocument,
  stream: PdfStream,
  name: string,
): FormGeometry {
  const dictionary = stream.dictionary;
  const bbox = readBBox(document, dictionary, name);
  const matrix = readMatrix(document, dictionary, name);
  const resources = readResources(document, dictionary, name);
  return { matrix, bbox, resources };
}

export function createBBoxPath(bbox: FormBBox): Path {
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

export type FormClip = {
  readonly path: Path;
  readonly matrix: Matrix;
};

export function formClip(bbox: FormBBox, matrix: Matrix): FormClip {
  const exact = { path: createBBoxPath(bbox), matrix };
  const bounds = formDeviceBounds(bbox, matrix);
  if (bounds === undefined) return exact;
  const thinAcross = bounds.right - bounds.left < MIN_EXACT_CLIP_SIDE;
  const thinDown = bounds.bottom - bounds.top < MIN_EXACT_CLIP_SIDE;
  const upright = (matrix.b === 0 && matrix.c === 0) || (matrix.a === 0 && matrix.d === 0);
  if (!(thinAcross && thinDown) && !(upright && (thinAcross || thinDown))) return exact;
  const whole: FormBBox = {
    left: thinAcross ? Math.floor(bounds.left) : bounds.left,
    bottom: thinDown ? Math.floor(bounds.top) : bounds.top,
    right: thinAcross ? Math.ceil(bounds.right) : bounds.right,
    top: thinDown ? Math.ceil(bounds.bottom) : bounds.bottom,
  };
  return { path: createBBoxPath(whole), matrix: IDENTITY };
}

export function formDeviceBounds(bbox: FormBBox, matrix: Matrix): DeviceBounds | undefined {
  const cornersX = [
    matrix.a * bbox.left + matrix.c * bbox.bottom + matrix.e,
    matrix.a * bbox.right + matrix.c * bbox.bottom + matrix.e,
    matrix.a * bbox.right + matrix.c * bbox.top + matrix.e,
    matrix.a * bbox.left + matrix.c * bbox.top + matrix.e,
  ];
  const cornersY = [
    matrix.b * bbox.left + matrix.d * bbox.bottom + matrix.f,
    matrix.b * bbox.right + matrix.d * bbox.bottom + matrix.f,
    matrix.b * bbox.right + matrix.d * bbox.top + matrix.f,
    matrix.b * bbox.left + matrix.d * bbox.top + matrix.f,
  ];
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < cornersX.length; index++) {
    const x = cornersX[index] ?? 0;
    const y = cornersY[index] ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, top, right, bottom };
}

function readBBox(document: CosDocument, dictionary: PdfDictionary, name: string): FormBBox {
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
  const y3 = coordinates[3] ?? 0;
  return {
    left: Math.min(x1, x2),
    bottom: Math.min(y1, y3),
    right: Math.max(x1, x2),
    top: Math.max(y1, y3),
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
