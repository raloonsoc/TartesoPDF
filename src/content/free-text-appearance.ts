import type { PdfDictionary } from '../cos/objects.ts';
import { dictionaryEntry, nameEntry, numberEntry, resolveEntry } from './annotation-values.ts';
import { writePolyline } from './appearance-paths.ts';
import { parseDefaultAppearance } from './default-appearance.ts';
import { fieldTextValue, MAX_FIELD_CHARACTERS } from './field-attributes.ts';
import { FieldFont } from './field-font.ts';
import { findDefaultFont } from './font-lookup.ts';
import type { InterpreterContext } from './interpreter-context.ts';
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
import { writeParagraphs } from './text-field-appearance.ts';

const CALLOUT_VALUES = 6;
const HALF = 2;
const TYPEWRITER_INTENT = 'FreeTextTypeWriter';

export function writeFreeText(
  context: InterpreterContext,
  markup: Markup,
  form: PdfDictionary | undefined,
): void {
  const { document, annotation, builder } = markup;
  const source = resolveEntry(document, annotation, 'DA');
  const bytes =
    source !== null && typeof source === 'object' && source.kind === 'string'
      ? source.bytes
      : new Uint8Array(0);
  const appearance = parseDefaultAppearance(bytes, context.recorder);
  const typewriter = nameEntry(document, annotation, 'IT') === TYPEWRITER_INTENT;
  const width = typewriter ? 0 : markup.border.width;
  const background = annotationColor(markup, 'C', 'fill');
  const area = insetRectangle(markup);
  writeOpacity(markup);
  if (width > 0) writeStrokeStyle(markup, strokeFrom(appearance.color));
  writeCallout(markup, width, background);
  if (background !== undefined) {
    builder.write(background);
    builder.operator('re', area.left, area.bottom, area.width, area.height);
    builder.write('f');
  }
  if (width > 0 && area.width > width && area.height > width) {
    const inset = width / HALF;
    builder.operator(
      're',
      area.left + inset,
      area.bottom + inset,
      area.width - width,
      area.height - width,
    );
    builder.write('S');
  }
  let text = fieldTextValue(document, resolveEntry(document, annotation, 'Contents')) ?? '';
  if (text.length > MAX_FIELD_CHARACTERS) {
    addProblem(
      context.recorder,
      `Un texto libre supera el tope de ${MAX_FIELD_CHARACTERS} caracteres`,
    );
    text = text.slice(0, MAX_FIELD_CHARACTERS);
  }
  if (text === '') return;
  const own = dictionaryEntry(document, annotation, 'DR') === undefined ? undefined : annotation;
  const owners = [
    [own, 'DR'],
    [form, 'DR'],
  ] as const;
  const font = findDefaultFont(context, owners, appearance.fontName);
  builder.write('q');
  builder.operator('re', area.left, area.bottom, area.width, area.height);
  builder.write('W n');
  builder.operator('cm', 1, 0, 0, 1, area.left, area.bottom);
  writeParagraphs(
    {
      builder,
      frame: {
        width: area.width,
        height: area.height,
        border: { ...markup.border, width },
        characteristics: undefined,
      },
      font: new FieldFont(context, font),
      size: appearance.fontSize,
      color: appearance.color,
      quadding: numberEntry(document, annotation, 'Q') ?? 0,
    },
    text,
  );
  builder.write('Q');
}

function writeCallout(markup: Markup, width: number, background: string | undefined): void {
  const object = markup.annotation.entries.get('CL') ?? null;
  const points = coordinates(markup, object, CALLOUT_VALUES);
  const [tip, next] = points;
  if (width <= 0 || tip === undefined || next === undefined) return;
  for (const point of points) cover(markup, point, width);
  writePolyline(markup.builder, points);
  markup.builder.write('S');
  writeLineEnding(markup, readEndings(markup)[0], tip, next, background);
}

function strokeFrom(fill: string): string {
  return fill.replace(/ (g|rg|k)$/, (operator) => operator.toUpperCase());
}
