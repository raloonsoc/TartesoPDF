import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { dictionaryEntry, resolveEntry } from './annotation-values.ts';
import type { Placement } from './annotation-placement.ts';
import { writeCaption, writeMark } from './button-appearance.ts';
import { writeChoiceField } from './choice-field-appearance.ts';
import { parseDefaultAppearance } from './default-appearance.ts';
import { type Field, fieldEntry, fieldNumber } from './field-attributes.ts';
import type { FieldContent } from './field-content.ts';
import { FieldFont } from './field-font.ts';
import { namedStandardFont } from './field-fallback-fonts.ts';
import { AppearanceBuilder, type GenerationBudget } from './generated-appearance.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { addProblem } from './problem-report.ts';
import { writeTextField } from './text-field-appearance.ts';
import { readWidgetFrame, type WidgetFrame, writeFrame } from './widget-frame.ts';

const RADIO_FLAG = 1 << 15;
const PUSHBUTTON_FLAG = 1 << 16;
const HALF = 2;

type WidgetRequest = {
  readonly field: Field;
  readonly rectangle: Placement;
  readonly state: string | undefined;
  readonly existing: PdfStream | undefined;
  readonly budget: GenerationBudget;
};

export function generateWidgetAppearance(
  context: InterpreterContext,
  request: WidgetRequest,
): PdfStream | undefined {
  const { document } = context;
  const { field, rectangle } = request;
  const type = fieldEntry(document, field, 'FT');
  if (type === null || typeof type !== 'object' || type.kind !== 'name') return undefined;
  if (type.value !== 'Tx' && type.value !== 'Ch' && type.value !== 'Btn') return undefined;
  if (!(rectangle.width > 0) || !(rectangle.height > 0)) return undefined;
  const frame = readWidgetFrame(document, field.widget, rectangle.width, rectangle.height);
  const builder = new AppearanceBuilder(request.budget);
  const flags = fieldNumber(document, field, 'Ff') ?? 0;
  const radio = type.value === 'Btn' && (flags & RADIO_FLAG) !== 0;
  writeFrame(builder, frame, radio ? 'circle' : 'box');
  const border = frame.border.width;
  builder.write('q');
  builder.operator('re', border, border, frame.width - border * HALF, frame.height - border * HALF);
  builder.write('W n');
  const content = readContent(context, request, frame, builder);
  if (type.value === 'Tx') writeTextField(document, field, content, context.recorder);
  else if (type.value === 'Ch') writeChoiceField(document, field, content, context.recorder);
  else if ((flags & PUSHBUTTON_FLAG) !== 0) writeCaption(document, content);
  else writeMark(context, content, radio ? 'radio' : 'check', request.state);
  builder.write('Q');
  const bbox = { left: 0, bottom: 0, right: frame.width, top: frame.height };
  return builder.toStream(document, bbox, frame.matrix);
}

function readContent(
  context: InterpreterContext,
  request: WidgetRequest,
  frame: WidgetFrame,
  builder: AppearanceBuilder,
): FieldContent {
  const { document } = context;
  const { field } = request;
  const { dictionary } = field.settings;
  const source = fieldEntry(document, field, 'DA') ?? resolveEntry(document, dictionary, 'DA');
  const bytes =
    source !== null && typeof source === 'object' && source.kind === 'string'
      ? source.bytes
      : new Uint8Array(0);
  const appearance = parseDefaultAppearance(bytes, context.recorder);
  const quadding = fieldNumber(document, field, 'Q') ?? resolveEntry(document, dictionary, 'Q');
  return {
    builder,
    frame,
    font: new FieldFont(context, findFont(context, request, appearance.fontName)),
    size: appearance.fontSize,
    color: appearance.color,
    quadding: typeof quadding === 'number' ? quadding : 0,
  };
}

function findFont(
  context: InterpreterContext,
  request: WidgetRequest,
  name: string | undefined,
): PdfDictionary {
  if (name === undefined) return namedStandardFont(undefined);
  const { document } = context;
  const { widget, settings } = request.field;
  const owners = [widget, settings.dictionary, request.existing?.dictionary];
  for (const [index, owner] of owners.entries()) {
    const key = index === owners.length - 1 ? 'Resources' : 'DR';
    const resources = dictionaryEntry(document, owner, key);
    const fonts = dictionaryEntry(document, resources, 'Font');
    const font = dictionaryEntry(document, fonts, name);
    if (font !== undefined) return font;
  }
  addProblem(
    context.recorder,
    `No existe la fuente /${name} del /DA de un campo; se usa una sustituta`,
  );
  return namedStandardFont(name);
}
