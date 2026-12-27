import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';
import type { Rotation } from '../cos/page-attributes.ts';
import { dictionaryEntry, numberEntry } from './annotation-values.ts';
import { writeEllipse, writePolyline } from './appearance-paths.ts';
import { type BorderStyle, colorOperator, dashOperator, readBorderStyle } from './border-style.ts';
import type { AppearanceBuilder } from './generated-appearance.ts';
import type { Matrix } from './matrix.ts';

const FULL_TURN = 360;
const HALF = 2;
const LIGHT_EDGES = { beveled: '1 g', inset: '0.5 g' } as const;
const DARK_EDGES = { beveled: '0.5 g', inset: '0.75 g' } as const;
const ROTATIONS: Readonly<Record<Rotation, Matrix>> = {
  0: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  90: { a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 },
  180: { a: -1, b: 0, c: 0, d: -1, e: 0, f: 0 },
  270: { a: 0, b: -1, c: 1, d: 0, e: 0, f: 0 },
};

export type WidgetFrame = {
  readonly width: number;
  readonly height: number;
  readonly matrix: Matrix;
  readonly characteristics: PdfDictionary | undefined;
  readonly border: BorderStyle;
  readonly background: string | undefined;
  readonly stroke: string | undefined;
};

export function readWidgetFrame(
  document: CosDocument,
  widget: PdfDictionary,
  width: number,
  height: number,
): WidgetFrame {
  const characteristics = dictionaryEntry(document, widget, 'MK');
  const turn = numberEntry(document, characteristics, 'R') ?? 0;
  const normalized = ((turn % FULL_TURN) + FULL_TURN) % FULL_TURN;
  const rotation: Rotation =
    normalized === 90 || normalized === 180 || normalized === 270 ? normalized : 0;
  const sideways = rotation === 90 || rotation === 270;
  const style = readBorderStyle(document, widget);
  const borderColor = characteristics?.entries.get('BC');
  const stroke = colorOperator(document, borderColor, 'stroke');
  const local = {
    width: sideways ? height : width,
    height: sideways ? width : height,
  };
  const widest = Math.min(local.width, local.height) / HALF;
  const borderWidth = stroke === undefined ? 0 : Math.min(style.width, widest);
  return {
    ...local,
    matrix: ROTATIONS[rotation],
    characteristics,
    border: { ...style, width: borderWidth },
    background: colorOperator(document, characteristics?.entries.get('BG'), 'fill'),
    stroke,
  };
}

export function writeFrame(
  builder: AppearanceBuilder,
  frame: WidgetFrame,
  shape: 'box' | 'circle',
): void {
  const { width, height, background, stroke, border } = frame;
  const center = { x: width / HALF, y: height / HALF };
  if (background !== undefined) {
    builder.write(background);
    if (shape === 'circle') {
      const radius = Math.min(width, height) / HALF;
      writeEllipse(builder, center, radius, radius);
    } else builder.operator('re', 0, 0, width, height);
    builder.write('f');
  }
  if (stroke === undefined || border.width <= 0) return;
  builder.write('q');
  builder.write(stroke);
  builder.operator('w', border.width);
  if (border.kind === 'dashed') builder.write(dashOperator(border.dash));
  const inset = border.width / HALF;
  if (shape === 'circle') {
    const radius = Math.min(width, height) / HALF - inset;
    writeEllipse(builder, center, radius, radius);
    builder.write('S');
  } else if (border.kind === 'underline') {
    writePolyline(builder, [
      { x: 0, y: inset },
      { x: width, y: inset },
    ]);
    builder.write('S');
  } else {
    builder.operator('re', inset, inset, width - border.width, height - border.width);
    builder.write('S');
    if (border.kind === 'beveled' || border.kind === 'inset') {
      writeRelief(builder, frame, border.kind);
    }
  }
  builder.write('Q');
}

function writeRelief(
  builder: AppearanceBuilder,
  frame: WidgetFrame,
  kind: 'beveled' | 'inset',
): void {
  const { width, height, border } = frame;
  const outer = border.width;
  const inner = outer * HALF;
  builder.write(LIGHT_EDGES[kind]);
  writePolyline(builder, [
    { x: outer, y: outer },
    { x: outer, y: height - outer },
    { x: width - outer, y: height - outer },
    { x: width - inner, y: height - inner },
    { x: inner, y: height - inner },
    { x: inner, y: inner },
  ]);
  builder.write('f');
  builder.write(DARK_EDGES[kind]);
  writePolyline(builder, [
    { x: width - outer, y: height - outer },
    { x: width - outer, y: outer },
    { x: outer, y: outer },
    { x: inner, y: inner },
    { x: width - inner, y: inner },
    { x: width - inner, y: height - inner },
  ]);
  builder.write('f');
}
