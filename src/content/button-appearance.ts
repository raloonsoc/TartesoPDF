import type { CosDocument } from '../cos/document.ts';
import { resolveEntry } from './annotation-values.ts';
import { writeEllipse } from './appearance-paths.ts';
import { OFF_STATE } from './button-state.ts';
import { fieldTextValue } from './field-attributes.ts';
import type { FieldContent } from './field-content.ts';
import { FieldFont } from './field-font.ts';
import { ZAPF_DINGBATS } from './field-fallback-fonts.ts';
import { writeTextLine } from './field-text.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import type { PdfFont } from './simple-font.ts';
import { writeSingleLine } from './text-field-appearance.ts';

const MARK_SCALE = 0.8;
const MARK_HEIGHT = 0.7;
const DOT_RADIUS = 0.25;
const HALF = 2;
const CHECK_CODE = '4';
const DOT_CODE = 'l';

export function writeCaption(document: CosDocument, content: FieldContent): void {
  const caption = readCaption(document, content);
  if (caption !== undefined) writeSingleLine({ ...content, quadding: 1 }, caption);
}

function readCaption(document: CosDocument, content: FieldContent): string | undefined {
  return fieldTextValue(document, resolveEntry(document, content.frame.characteristics, 'CA'));
}

export function writeMark(
  context: InterpreterContext,
  content: FieldContent,
  kind: 'check' | 'radio',
  state: string | undefined,
): void {
  if (state === undefined || state === OFF_STATE) return;
  const { builder, frame, color } = content;
  const dingbats = context.fonts.getFont(ZAPF_DINGBATS, context.recorder).font;
  const code =
    visibleMark(dingbats, readCaption(context.document, content)) ??
    (kind === 'radio' ? DOT_CODE : CHECK_CODE);
  const side = Math.min(frame.width, frame.height);
  if (kind === 'radio' && code === DOT_CODE) {
    builder.write(color);
    const radius = side * DOT_RADIUS;
    writeEllipse(builder, { x: frame.width / HALF, y: frame.height / HALF }, radius, radius);
    builder.write('f');
    return;
  }
  const character = dingbats.unicode(code.charCodeAt(0), 1) ?? '';
  const glyphs = new FieldFont(context, ZAPF_DINGBATS).shape(character);
  const size = content.size > 0 ? content.size : side * MARK_SCALE;
  const width = (glyphs[0]?.advance ?? 0) * size;
  const y = (frame.height - size * MARK_HEIGHT) / HALF;
  writeTextLine(builder, glyphs, { size, color }, (frame.width - width) / HALF, y);
}

function visibleMark(dingbats: PdfFont, caption: string | undefined): string | undefined {
  const mark = caption?.trim().charAt(0) ?? '';
  if (mark === '' || dingbats.outline(mark.charCodeAt(0), 1) === undefined) return undefined;
  return mark;
}
