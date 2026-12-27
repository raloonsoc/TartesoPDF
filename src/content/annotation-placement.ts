import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';
import type { Rotation } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { numberList } from './annotation-values.ts';
import { type FormGeometry, formDeviceBounds } from './form-geometry.ts';
import type { Matrix } from './matrix.ts';

const RECTANGLE_ITEMS = 4;
const QUARTER_TURNS: Readonly<Record<Rotation, readonly [number, number]>> = {
  0: [1, 0],
  90: [0, 1],
  180: [-1, 0],
  270: [0, -1],
};

export type Placement = {
  readonly left: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
};

export function readRectangle(document: CosDocument, annotation: PdfDictionary): Placement {
  const numbers = numberList(document, annotation.entries.get('Rect') ?? null, RECTANGLE_ITEMS + 1);
  const [x1, y1, x2, y2] = numbers ?? [];
  if (
    numbers?.length !== RECTANGLE_ITEMS ||
    x1 === undefined ||
    y1 === undefined ||
    x2 === undefined ||
    y2 === undefined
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

export function fitToRectangle(geometry: FormGeometry, rectangle: Placement): Matrix | undefined {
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

export function counterRotation(rotation: Rotation, rectangle: Placement): Matrix {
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
