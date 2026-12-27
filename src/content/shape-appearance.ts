import { arrayItems } from './annotation-values.ts';
import { type Point, writeEllipse, writePolyline } from './appearance-paths.ts';
import { readEndings, writeLineEnding } from './line-endings.ts';
import {
  annotationColor,
  coordinates,
  cover,
  insetRectangle,
  type Markup,
  writeOpacity,
  writeStrokeStyle,
} from './markup-values.ts';
import { addProblem } from './problem-report.ts';

const MAX_VERTEX_VALUES = 100_000;
const MAX_INK_PATHS = 10_000;

const LINE_VALUES = 4;
const HALF = 2;
const DEFAULT_STROKE = '0 0 0 RG';
const OVERSIZED_BORDER_WIDTH = 1;

export function writeFigure(markup: Markup, shape: 'Square' | 'Circle'): void {
  const stroke = markup.border.width > 0 ? annotationColor(markup, 'C', 'stroke') : undefined;
  const fill = annotationColor(markup, 'IC', 'fill');
  if (stroke === undefined && fill === undefined) return;
  const { builder } = markup;
  writeOpacity(markup);
  if (stroke !== undefined) writeStrokeStyle(markup, stroke);
  if (fill !== undefined) builder.write(fill);
  const inset = stroke === undefined ? 0 : markup.border.width / HALF;
  const area = insetRectangle(markup);
  const width = area.width - inset * HALF;
  const height = area.height - inset * HALF;
  if (!(width > 0) || !(height > 0)) return;
  if (shape === 'Square') {
    builder.operator('re', area.left + inset, area.bottom + inset, width, height);
  } else {
    const center = { x: area.left + area.width / HALF, y: area.bottom + area.height / HALF };
    writeEllipse(builder, center, width / HALF, height / HALF);
  }
  builder.write(fill === undefined ? 'S' : stroke === undefined ? 'f' : 'B');
}

export function writeLink(markup: Markup): void {
  const color = annotationColor(markup, 'C', 'stroke');
  if (color === undefined || markup.border.width <= 0) return;
  const { builder, rectangle } = markup;
  const fits = markup.border.width * HALF <= Math.min(rectangle.width, rectangle.height);
  const width = fits ? markup.border.width : OVERSIZED_BORDER_WIDTH;
  const inset = width / HALF;
  writeStrokeStyle({ ...markup, border: { ...markup.border, width } }, color);
  if (markup.border.kind === 'underline') {
    writePolyline(builder, [
      { x: rectangle.left, y: rectangle.bottom + inset },
      { x: rectangle.left + rectangle.width, y: rectangle.bottom + inset },
    ]);
  } else {
    builder.operator(
      're',
      rectangle.left + inset,
      rectangle.bottom + inset,
      rectangle.width - width,
      rectangle.height - width,
    );
  }
  builder.write('S');
}

export function writeVertices(markup: Markup, shape: 'Line' | 'Polygon' | 'PolyLine'): void {
  const key = shape === 'Line' ? 'L' : 'Vertices';
  const limit = shape === 'Line' ? LINE_VALUES : MAX_VERTEX_VALUES;
  const points = coordinates(markup, markup.annotation.entries.get(key) ?? null, limit);
  if (points.length < HALF) return;
  const stroke =
    markup.border.width > 0 ? annotationColor(markup, 'C', 'stroke', DEFAULT_STROKE) : undefined;
  const fill = annotationColor(markup, 'IC', 'fill');
  const filled = shape === 'Polygon' && fill !== undefined;
  if (stroke === undefined && !filled) return;
  for (const point of points) cover(markup, point, markup.border.width);
  const { builder } = markup;
  writeOpacity(markup);
  if (stroke !== undefined) writeStrokeStyle(markup, stroke);
  if (fill !== undefined) builder.write(fill);
  writePolyline(builder, points);
  if (shape === 'Polygon') {
    builder.write('h');
    builder.write(filled ? (stroke === undefined ? 'f' : 'B') : 'S');
    return;
  }
  builder.write('S');
  writeEnds(markup, points, fill);
}

function writeEnds(markup: Markup, points: readonly Point[], fill: string | undefined): void {
  const [start, end] = readEndings(markup);
  const [first, second] = points;
  const last = points[points.length - 1];
  const previous = points[points.length - HALF];
  if (first !== undefined && second !== undefined) {
    writeLineEnding(markup, start, first, second, fill);
  }
  if (last !== undefined && previous !== undefined) {
    writeLineEnding(markup, end, last, previous, fill);
  }
}

export function writeInk(markup: Markup): void {
  const stroke =
    markup.border.width > 0 ? annotationColor(markup, 'C', 'stroke', DEFAULT_STROKE) : undefined;
  if (stroke === undefined) return;
  const lists = arrayItems(markup.document, markup.annotation.entries.get('InkList') ?? null) ?? [];
  if (lists.length > MAX_INK_PATHS) {
    addProblem(markup.recorder, `Una tinta supera el tope de ${MAX_INK_PATHS} trazos`);
  }
  const { builder } = markup;
  writeOpacity(markup);
  writeStrokeStyle(markup, stroke);
  builder.write('1 J 1 j');
  let remaining = MAX_VERTEX_VALUES;
  for (const list of lists.slice(0, MAX_INK_PATHS)) {
    if (remaining <= 0) {
      addProblem(markup.recorder, `Una tinta supera el tope de ${MAX_VERTEX_VALUES} coordenadas`);
      break;
    }
    const points = coordinates(markup, list, remaining);
    remaining -= points.length * HALF;
    const [first] = points;
    if (first === undefined) continue;
    for (const point of points) cover(markup, point, markup.border.width);
    writePolyline(builder, points.length === 1 ? [first, first] : points);
    builder.write('S');
  }
}
