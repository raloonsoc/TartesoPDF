import type { CosDocument } from '../cos/document.ts';
import { arrayItems, numberList } from './annotation-values.ts';
import { type OptionList, readOptions, readValues, selectedOptions } from './choice-options.ts';
import { type Field, fieldEntry, fieldNumber } from './field-attributes.ts';
import type { FieldCache } from './field-cache.ts';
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

const MAX_INDICES = 10_000;

const COMBO_FLAG = 1 << 17;
const SELECTION_COLOR = '0.6 0.7569 0.8549 rg';
const BASELINE_DROP = 0.875;
const HALF = 2;

export function writeChoiceField(
  document: CosDocument,
  field: Field,
  content: FieldContent,
  cache: FieldCache,
  recorder: ProblemRecorder,
): void {
  const options = cachedOptions(document, field, cache);
  if (options.truncated) addProblem(recorder, 'Un campo de selección tiene demasiadas opciones');
  const values = readValues(document, fieldEntry(document, field, 'V'));
  const indices = numberList(document, fieldEntry(document, field, 'I'), MAX_INDICES) ?? [];
  const flags = fieldNumber(document, field, 'Ff') ?? 0;
  if ((flags & COMBO_FLAG) !== 0) {
    const [value] = values;
    if (value === undefined) return;
    const [index] = selectedOptions(options, [value], indices);
    writeSingleLine(content, options.items[index ?? -1]?.label ?? value);
    return;
  }
  writeList(document, field, content, options, new Set(selectedOptions(options, values, indices)));
}

function cachedOptions(document: CosDocument, field: Field, cache: FieldCache): OptionList {
  const entries = arrayItems(document, fieldEntry(document, field, 'Opt')) ?? [];
  const known = cache.options.get(entries);
  if (known !== undefined) return known;
  const options = readOptions(document, entries);
  cache.options.set(entries, options);
  return options;
}

function writeList(
  document: CosDocument,
  field: Field,
  content: FieldContent,
  options: OptionList,
  selected: ReadonlySet<number>,
): void {
  const { builder, font, frame, quadding, color } = content;
  const top = Math.floor(fieldNumber(document, field, 'TI') ?? 0);
  const first = top >= 0 && top < options.items.length ? top : 0;
  const size = content.size > 0 ? content.size : MAX_AUTO_SIZE;
  const height = size * LINE_HEIGHT;
  const border = frame.border.width;
  const padding = border + TEXT_PADDING;
  let edge = frame.height - border;
  for (let index = first; index < options.items.length && edge > border; index += 1) {
    const option = options.items[index];
    if (option === undefined) continue;
    if (selected.has(index)) {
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
