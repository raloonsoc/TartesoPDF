import type { CosDocument } from '../cos/document.ts';
import {
  type Field,
  fieldEntry,
  fieldNumber,
  fieldTextValue,
  MAX_FIELD_CHARACTERS,
} from './field-attributes.ts';
import type { FieldContent } from './field-content.ts';
import type { FieldGlyph } from './field-font.ts';
import {
  alignedStart,
  ASCENT,
  DESCENT,
  LINE_HEIGHT,
  MAX_AUTO_SIZE,
  MIN_AUTO_SIZE,
  TEXT_PADDING,
  textWidth,
  writeTextLine,
} from './field-text.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

const MAX_TEXT_LINES = 1000;

const MULTILINE_FLAG = 1 << 12;
const PASSWORD_FLAG = 1 << 13;
const FILE_SELECT_FLAG = 1 << 20;
const COMB_FLAG = 1 << 24;
const AUTO_SIZE_STEP = 0.5;
const HALF = 2;
const PASSWORD_MARK = '*';
const LINE_BREAK = /\r\n|\r|\n/;

export function writeTextField(
  document: CosDocument,
  field: Field,
  content: FieldContent,
  recorder: ProblemRecorder,
): void {
  const flags = fieldNumber(document, field, 'Ff') ?? 0;
  const maxLength = fieldNumber(document, field, 'MaxLen');
  let value = fieldTextValue(document, fieldEntry(document, field, 'V')) ?? '';
  if (value.length > MAX_FIELD_CHARACTERS) {
    addProblem(
      recorder,
      `El valor de un campo supera el tope de ${MAX_FIELD_CHARACTERS} caracteres`,
    );
    value = value.slice(0, MAX_FIELD_CHARACTERS);
  }
  const limit = maxLength !== undefined && maxLength > 0 ? Math.floor(maxLength) : undefined;
  const characters = Array.from(value).slice(0, limit);
  const masked = (flags & PASSWORD_FLAG) !== 0;
  const shown = masked ? PASSWORD_MARK.repeat(characters.length) : characters.join('');
  if (shown === '') return;
  if ((flags & MULTILINE_FLAG) !== 0) {
    writeParagraphs(content, shown);
    return;
  }
  const comb = (flags & COMB_FLAG) !== 0 && (flags & (PASSWORD_FLAG | FILE_SELECT_FLAG)) === 0;
  const line = shown.split(LINE_BREAK).join(' ');
  if (comb && limit !== undefined) writeComb(content, line, limit);
  else writeSingleLine(content, line);
}

export function writeSingleLine(content: FieldContent, text: string): void {
  const { builder, font, frame, quadding } = content;
  const glyphs = font.shape(text);
  const padding = frame.border.width + TEXT_PADDING;
  const size =
    content.size > 0
      ? content.size
      : fittingSize(
          frame.height,
          frame.border.width,
          frame.width - padding * HALF,
          textWidth(glyphs, 1),
        );
  const x = alignedStart(quadding, frame.width, textWidth(glyphs, size), padding);
  const y = (frame.height - size) / HALF + size * DESCENT;
  writeTextLine(builder, glyphs, { size, color: content.color }, x, y);
}

function fittingSize(height: number, border: number, room: number, widthAtOne: number): number {
  const byHeight = (height - Math.max(border, 1) * HALF) / LINE_HEIGHT;
  const byWidth = widthAtOne > 0 ? room / widthAtOne : byHeight;
  return Math.max(MIN_AUTO_SIZE, Math.min(byHeight, byWidth));
}

function writeComb(content: FieldContent, text: string, cells: number): void {
  const { builder, font, frame, quadding } = content;
  const glyphs = font.shape(text).slice(0, cells);
  const cell = frame.width / cells;
  let widest = 0;
  for (const glyph of glyphs) widest = Math.max(widest, glyph.advance);
  const size =
    content.size > 0 ? content.size : fittingSize(frame.height, frame.border.width, cell, widest);
  const empty = cells - glyphs.length;
  const skipped = quadding === 1 ? Math.floor(empty / HALF) : quadding === HALF ? empty : 0;
  const y = (frame.height - size) / HALF + size * DESCENT;
  for (const [index, glyph] of glyphs.entries()) {
    const x = cell * (skipped + index) + (cell - glyph.advance * size) / HALF;
    writeTextLine(builder, [glyph], { size, color: content.color }, x, y);
  }
}

export function writeParagraphs(content: FieldContent, text: string): void {
  const { builder, font, frame, quadding } = content;
  const paragraphs = text.split(LINE_BREAK, MAX_TEXT_LINES).map((line) => font.shape(line));
  const padding = frame.border.width + TEXT_PADDING;
  const inset = frame.border.width + 1;
  const room = frame.width - padding * HALF;
  let size = content.size > 0 ? content.size : MAX_AUTO_SIZE;
  let lines = wrapLines(paragraphs, room / size);
  while (
    content.size <= 0 &&
    size > MIN_AUTO_SIZE &&
    lines.length * size * LINE_HEIGHT > frame.height - inset * HALF
  ) {
    size -= AUTO_SIZE_STEP;
    lines = wrapLines(paragraphs, room / size);
  }
  let y = frame.height - inset - size * ASCENT;
  for (const line of lines) {
    if (y + size * ASCENT <= 0) return;
    const x = alignedStart(quadding, frame.width, textWidth(line, size), padding);
    writeTextLine(builder, line, { size, color: content.color }, x, y);
    y -= size * LINE_HEIGHT;
  }
}

function wrapLines(
  paragraphs: readonly (readonly FieldGlyph[])[],
  room: number,
): readonly (readonly FieldGlyph[])[] {
  const lines: (readonly FieldGlyph[])[] = [];
  for (const paragraph of paragraphs) {
    let start = 0;
    do {
      const end = lineEnd(paragraph, start, room);
      lines.push(paragraph.slice(start, end));
      start = end;
      while (paragraph[start]?.text === ' ') start += 1;
    } while (start < paragraph.length && lines.length < MAX_TEXT_LINES);
    if (lines.length >= MAX_TEXT_LINES) break;
  }
  return lines;
}

function lineEnd(glyphs: readonly FieldGlyph[], start: number, room: number): number {
  let width = 0;
  let space: number | undefined;
  for (let index = start; index < glyphs.length; index += 1) {
    const glyph = glyphs[index];
    if (glyph === undefined) break;
    if (glyph.text === ' ') space = index;
    width += glyph.advance;
    if (width > room && index > start) return space ?? index;
  }
  return glyphs.length;
}
