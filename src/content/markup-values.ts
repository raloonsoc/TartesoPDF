import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { nameEntry, numberEntry, numberList, pdfName } from './annotation-values.ts';
import { readRectangle, type Placement } from './annotation-placement.ts';
import type { Point } from './appearance-paths.ts';
import { type BorderStyle, colorOperator, dashOperator, readBorderStyle } from './border-style.ts';
import type { AppearanceBuilder } from './generated-appearance.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export type Composite = { readonly alpha: number; readonly blendMode: 'normal' | 'multiply' };

export type Markup = {
  readonly document: CosDocument;
  readonly annotation: PdfDictionary;
  readonly rectangle: Placement;
  readonly border: BorderStyle;
  readonly builder: AppearanceBuilder;
  readonly recorder: ProblemRecorder;
  readonly extent: Point[];
  readonly group: { composite: Composite | undefined };
};

export function createMarkup(
  document: CosDocument,
  annotation: PdfDictionary,
  builder: AppearanceBuilder,
  recorder: ProblemRecorder,
): Markup {
  const rectangle = readRectangle(document, annotation);
  const border = readBorderStyle(document, annotation);
  const { left, bottom, width, height } = rectangle;
  const extent = [
    { x: left, y: bottom },
    { x: left + width, y: bottom + height },
  ];
  const group = { composite: undefined };
  return { document, annotation, rectangle, border, builder, recorder, extent, group };
}

export function cover(markup: Markup, point: Point, margin = 0): void {
  markup.extent.push(
    { x: point.x - margin, y: point.y - margin },
    { x: point.x + margin, y: point.y + margin },
  );
}

export function markupBounds(markup: Markup): Placement {
  let left = Number.POSITIVE_INFINITY;
  let bottom = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.NEGATIVE_INFINITY;
  for (const { x, y } of markup.extent) {
    left = Math.min(left, x);
    bottom = Math.min(bottom, y);
    right = Math.max(right, x);
    top = Math.max(top, y);
  }
  return { left, bottom, width: right - left, height: top - bottom };
}

export function annotationColor(
  markup: Markup,
  key: 'C' | 'IC',
  paint: 'fill' | 'stroke',
  whenAbsent?: string,
): string | undefined {
  const entry: PdfObject | undefined = markup.annotation.entries.get(key);
  if (entry === undefined) return whenAbsent;
  return colorOperator(markup.document, entry, paint);
}

export function writeOpacity(markup: Markup, blend?: 'Multiply'): void {
  const declared = numberEntry(markup.document, markup.annotation, 'CA') ?? 1;
  const alpha = Math.min(Math.max(declared, 0), 1);
  if (alpha < 1) {
    markup.group.composite = { alpha, blendMode: blend === undefined ? 'normal' : 'multiply' };
  } else if (blend !== undefined) {
    markup.builder.graphicsState([['BM', pdfName(blend)]]);
  }
}

export function writeStrokeStyle(markup: Markup, color: string): void {
  const { builder, border } = markup;
  builder.write(color);
  builder.operator('w', border.width);
  if (border.kind === 'dashed') builder.write(dashOperator(border.dash));
}

export function coordinates(markup: Markup, object: PdfObject, limit: number): readonly Point[] {
  const numbers = numberList(markup.document, object, limit + 1) ?? [];
  if (numbers.length > limit) {
    const subtype = nameEntry(markup.document, markup.annotation, 'Subtype');
    addProblem(markup.recorder, `Una anotación /${subtype} supera el tope de ${limit} coordenadas`);
  }
  const points: Point[] = [];
  for (let index = 0; index + 1 < Math.min(numbers.length, limit); index += 2) {
    points.push({ x: numbers[index] ?? 0, y: numbers[index + 1] ?? 0 });
  }
  return points;
}

export function insetRectangle(markup: Markup): Placement {
  const { rectangle } = markup;
  const differences = numberList(markup.document, markup.annotation.entries.get('RD') ?? null, 4);
  if (differences?.length !== 4 || differences.some((value) => value < 0)) return rectangle;
  const [left = 0, top = 0, right = 0, bottom = 0] = differences;
  const width = rectangle.width - left - right;
  const height = rectangle.height - top - bottom;
  if (!(width > 0) || !(height > 0)) return rectangle;
  return { left: rectangle.left + left, bottom: rectangle.bottom + bottom, width, height };
}
