import type { CosDocument } from '../cos/document.ts';
import type { PdfObject } from '../cos/objects.ts';
import { arrayItems, numberList } from './annotation-values.ts';
import { type Field, fieldEntry, fieldNumber, fieldTextValue } from './field-attributes.ts';
import type { FieldContent } from './field-content.ts';
import {
  alignedStart,
  LINE_HEIGHT,
  MAX_AUTO_SIZE,
  TEXT_PADDING,
  textWidth,
  writeTextLine,
} from './field-text.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import { writeSingleLine } from './text-field-appearance.ts';

const MAX_OPTIONS = 10_000;

const COMBO_FLAG = 1 << 17;
const SELECTION_COLOR = '0.6 0.7569 0.8549 rg';
const BASELINE_DROP = 0.875;
const HALF = 2;

type Option = { readonly exportValue: string; readonly label: string };

export function writeChoiceField(
  document: CosDocument,
  field: Field,
  content: FieldContent,
  recorder: ProblemRecorder,
): void {
  const options = readOptions(document, fieldEntry(document, field, 'Opt'), recorder);
  const values = readValues(document, fieldEntry(document, field, 'V'));
  const flags = fieldNumber(document, field, 'Ff') ?? 0;
  if ((flags & COMBO_FLAG) !== 0) {
    const [value] = values;
    if (value === undefined) return;
    const label = options.find((option) => option.exportValue === value)?.label ?? value;
    writeSingleLine(content, label);
    return;
  }
  writeList(document, field, content, options, new Set(values));
}

function readOptions(
  document: CosDocument,
  object: PdfObject,
  recorder: ProblemRecorder,
): readonly Option[] {
  const items = arrayItems(document, object) ?? [];
  if (items.length > MAX_OPTIONS) {
    addProblem(recorder, `Un campo de selección supera el tope de ${MAX_OPTIONS} opciones`);
  }
  return items.slice(0, MAX_OPTIONS).map((item) => {
    const pair = arrayItems(document, item);
    const exportValue = fieldTextValue(document, pair?.[0] ?? item) ?? '';
    const label = pair === undefined ? exportValue : fieldTextValue(document, pair[1] ?? null);
    return { exportValue, label: label ?? exportValue };
  });
}

function readValues(document: CosDocument, value: PdfObject): readonly string[] {
  const items = arrayItems(document, value) ?? [value];
  const values: string[] = [];
  for (const item of items.slice(0, MAX_OPTIONS)) {
    const text = fieldTextValue(document, item);
    if (text !== undefined) values.push(text);
  }
  return values;
}

function writeList(
  document: CosDocument,
  field: Field,
  content: FieldContent,
  options: readonly Option[],
  values: ReadonlySet<string>,
): void {
  const { builder, font, frame, quadding, color } = content;
  const indices = numberList(document, fieldEntry(document, field, 'I'), MAX_OPTIONS);
  const selected = new Set(indices);
  const top = Math.floor(fieldNumber(document, field, 'TI') ?? 0);
  const first = top >= 0 && top < options.length ? top : 0;
  const size = content.size > 0 ? content.size : MAX_AUTO_SIZE;
  const height = size * LINE_HEIGHT;
  const border = frame.border.width;
  const padding = border + TEXT_PADDING;
  let edge = frame.height - border;
  for (let index = first; index < options.length && edge > border; index += 1) {
    const option = options[index];
    if (option === undefined) continue;
    if (indices === undefined ? values.has(option.exportValue) : selected.has(index)) {
      builder.write(SELECTION_COLOR);
      builder.operator('re', border, edge - height, frame.width - border * HALF, height);
      builder.write('f');
    }
    const glyphs = font.shape(option.label);
    const x = alignedStart(quadding, frame.width, textWidth(glyphs, size), padding);
    writeTextLine(builder, glyphs, { size, color }, x, edge - size * BASELINE_DROP);
    edge -= height;
  }
}
