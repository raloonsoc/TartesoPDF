import type { CosDocument } from './document.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';

export type Rectangle = {
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
  readonly top: number;
};

export type Rotation = 0 | 90 | 180 | 270;

export type InheritableAttributes = {
  readonly resources: PdfObject | undefined;
  readonly mediaBox: PdfObject | undefined;
  readonly cropBox: PdfObject | undefined;
  readonly rotate: PdfObject | undefined;
};

export type PageAttributes = {
  readonly resources: PdfDictionary | undefined;
  readonly mediaBox: Rectangle;
  readonly cropBox: Rectangle;
  readonly rotation: Rotation;
  readonly userUnit: number;
};

export const NO_ATTRIBUTES: InheritableAttributes = {
  resources: undefined,
  mediaBox: undefined,
  cropBox: undefined,
  rotate: undefined,
};

const US_LETTER: Rectangle = { left: 0, bottom: 0, right: 612, top: 792 };
const RECTANGLE_COORDINATES = 4;
const FULL_TURN = 360;
const QUARTER_TURN = 90;
const HALF_TURN = 180;
const THREE_QUARTER_TURN = 270;
const DEFAULT_USER_UNIT = 1;

export function asDictionary(value: PdfObject | undefined): PdfDictionary | undefined {
  if (value === undefined || value === null || typeof value !== 'object') return undefined;
  if (value.kind !== 'dictionary') return undefined;
  return value;
}

export function inheritAttributes(
  dictionary: PdfDictionary,
  parent: InheritableAttributes,
): InheritableAttributes {
  const resources = dictionary.entries.get('Resources');
  const mediaBox = dictionary.entries.get('MediaBox');
  const cropBox = dictionary.entries.get('CropBox');
  const rotate = dictionary.entries.get('Rotate');
  if (
    resources === undefined &&
    mediaBox === undefined &&
    cropBox === undefined &&
    rotate === undefined
  ) {
    return parent;
  }
  return {
    resources: resources ?? parent.resources,
    mediaBox: mediaBox ?? parent.mediaBox,
    cropBox: cropBox ?? parent.cropBox,
    rotate: rotate ?? parent.rotate,
  };
}

export function resolveAttributes(
  document: CosDocument,
  attributes: InheritableAttributes,
  dictionary: PdfDictionary,
): PageAttributes {
  const mediaBox = readRectangle(document, attributes.mediaBox) ?? US_LETTER;
  return {
    resources: resolveResources(document, attributes.resources),
    mediaBox,
    cropBox: resolveCropBox(document, attributes.cropBox, mediaBox),
    rotation: readRotation(document, attributes.rotate),
    userUnit: readUserUnit(document, dictionary),
  };
}

function readUserUnit(document: CosDocument, dictionary: PdfDictionary): number {
  const entry = dictionary.entries.get('UserUnit');
  if (entry === undefined) return DEFAULT_USER_UNIT;
  const value = readNumber(document, entry);
  if (value === undefined || !Number.isFinite(value) || value <= 0) return DEFAULT_USER_UNIT;
  return value;
}

function resolveResources(
  document: CosDocument,
  object: PdfObject | undefined,
): PdfDictionary | undefined {
  if (object === undefined) return undefined;
  return asDictionary(document.resolve(object));
}

function resolveCropBox(
  document: CosDocument,
  object: PdfObject | undefined,
  mediaBox: Rectangle,
): Rectangle {
  const cropBox = readRectangle(document, object);
  if (cropBox === undefined) return mediaBox;
  return intersect(cropBox, mediaBox) ?? mediaBox;
}

function readRectangle(
  document: CosDocument,
  object: PdfObject | undefined,
): Rectangle | undefined {
  const array = asArray(resolveOptional(document, object));
  if (array === undefined || array.length !== RECTANGLE_COORDINATES) return undefined;
  const x1 = readNumber(document, array[0]);
  const y1 = readNumber(document, array[1]);
  const x2 = readNumber(document, array[2]);
  const y2 = readNumber(document, array[3]);
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) {
    return undefined;
  }
  const left = Math.min(x1, x2);
  const bottom = Math.min(y1, y2);
  const right = Math.max(x1, x2);
  const top = Math.max(y1, y2);
  if (right <= left || top <= bottom) return undefined;
  return { left, bottom, right, top };
}

function intersect(a: Rectangle, b: Rectangle): Rectangle | undefined {
  const left = Math.max(a.left, b.left);
  const bottom = Math.max(a.bottom, b.bottom);
  const right = Math.min(a.right, b.right);
  const top = Math.min(a.top, b.top);
  if (right <= left || top <= bottom) return undefined;
  return { left, bottom, right, top };
}

function readRotation(document: CosDocument, object: PdfObject | undefined): Rotation {
  const value = readNumber(document, object);
  if (value === undefined) return 0;
  const normalized = ((value % FULL_TURN) + FULL_TURN) % FULL_TURN;
  switch (normalized) {
    case QUARTER_TURN:
      return 90;
    case HALF_TURN:
      return 180;
    case THREE_QUARTER_TURN:
      return 270;
    default:
      return 0;
  }
}

function resolveOptional(
  document: CosDocument,
  object: PdfObject | undefined,
): PdfObject | undefined {
  if (object === undefined) return undefined;
  return document.resolve(object);
}

function readNumber(document: CosDocument, object: PdfObject | undefined): number | undefined {
  const value = resolveOptional(document, object);
  if (typeof value !== 'number') return undefined;
  return value;
}

function asArray(value: PdfObject | undefined): readonly PdfObject[] | undefined {
  if (value === undefined || value === null || typeof value !== 'object') return undefined;
  if (value.kind !== 'array') return undefined;
  return value.items;
}
