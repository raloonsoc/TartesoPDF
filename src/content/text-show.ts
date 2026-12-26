import type { PdfArray, PdfObject, PdfString } from '../cos/objects.ts';
import type { GlyphRun } from './draw-target.ts';
import { strokeStyleFromState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import { addProblem } from './problem-report.ts';
import type { PdfFont } from './simple-font.ts';
import { renderModePaintsFill, renderModePaintsStroke, translationMatrix } from './text-state.ts';

export const MAX_GLYPHS_PER_PAGE = 1_000_000;

const SPACE_CODE = 32;
const TJ_NUMBER_SCALE = 1000;

export function isStringOperand(operand: PdfObject | undefined): operand is PdfString {
  return (
    operand !== undefined &&
    operand !== null &&
    typeof operand === 'object' &&
    operand.kind === 'string'
  );
}

function reportGlyphLimit(context: InterpreterContext): void {
  if (context.textObject.glyphLimitReported) return;
  context.textObject.glyphLimitReported = true;
  addProblem(
    context.recorder,
    `La página supera el tope de ${MAX_GLYPHS_PER_PAGE} glifos mostrados`,
  );
}

function emitRun(
  context: InterpreterContext,
  font: PdfFont,
  codes: Uint8Array,
  offsets: Float64Array,
  textMatrix: Matrix,
  fontSize: number,
  horizontalScale: number,
  rise: number,
): void {
  const graphics = context.graphics;
  const fill =
    renderModePaintsFill(graphics.renderMode) && graphics.fillSpace !== 'unsupported'
      ? graphics.fillColor
      : undefined;
  const stroke =
    renderModePaintsStroke(graphics.renderMode) && graphics.strokeSpace !== 'unsupported'
      ? { color: graphics.strokeColor, style: strokeStyleFromState(graphics) }
      : undefined;
  const run: GlyphRun = {
    font,
    codes,
    offsets,
    fontSize,
    horizontalScale,
    rise,
    textMatrix,
    matrix: graphics.ctm,
    fill,
    stroke,
  };
  context.target.showGlyphs(run);
}

export function showString(context: InterpreterContext, bytes: Uint8Array): void {
  if (bytes.length === 0) return;
  const loaded = context.graphics.font;
  if (loaded === undefined || loaded.composite) return;
  const font = loaded.font;
  const graphics = context.graphics;
  const fontSize = graphics.fontSize;
  const horizontalScale = graphics.horizontalScale;
  const rise = graphics.rise;
  const charSpacing = graphics.charSpacing;
  const wordSpacing = graphics.wordSpacing;
  const textObject = context.textObject;
  const remaining = MAX_GLYPHS_PER_PAGE - textObject.glyphCount;
  if (remaining <= 0) {
    reportGlyphLimit(context);
    return;
  }
  const startMatrix = textObject.matrix;
  const capacity = Math.min(bytes.length, remaining);
  const codes = new Uint8Array(capacity);
  const offsets = new Float64Array(capacity);
  let count = 0;
  let tx = 0;
  let limited = false;
  for (let index = 0; index < bytes.length; index++) {
    if (count >= capacity) {
      limited = true;
      break;
    }
    const code = bytes[index];
    if (code === undefined) continue;
    const advance = font.advance(code);
    const displacement =
      (advance * fontSize + charSpacing + (code === SPACE_CODE ? wordSpacing : 0)) *
      horizontalScale;
    codes[count] = code;
    offsets[count] = tx;
    count += 1;
    textObject.glyphCount += 1;
    tx += displacement;
  }
  if (limited) reportGlyphLimit(context);
  if (count > 0) {
    emitRun(
      context,
      font,
      capacity === count ? codes : codes.slice(0, count),
      capacity === count ? offsets : offsets.slice(0, count),
      startMatrix,
      fontSize,
      horizontalScale,
      rise,
    );
  }
  if (tx !== 0) textObject.matrix = multiply(translationMatrix(tx, 0), startMatrix);
}

export function showArray(context: InterpreterContext, array: PdfArray): void {
  const loaded = context.graphics.font;
  if (loaded === undefined || loaded.composite) return;
  const font = loaded.font;
  const graphics = context.graphics;
  const fontSize = graphics.fontSize;
  const horizontalScale = graphics.horizontalScale;
  const rise = graphics.rise;
  const charSpacing = graphics.charSpacing;
  const wordSpacing = graphics.wordSpacing;
  const textObject = context.textObject;
  let totalLength = 0;
  for (const item of array.items) {
    if (isStringOperand(item)) totalLength += item.bytes.length;
  }
  const remaining = Math.max(0, MAX_GLYPHS_PER_PAGE - textObject.glyphCount);
  if (totalLength > 0 && remaining === 0) {
    reportGlyphLimit(context);
    return;
  }
  const startMatrix = textObject.matrix;
  const capacity = Math.min(totalLength, remaining);
  const codes = new Uint8Array(capacity);
  const offsets = new Float64Array(capacity);
  let count = 0;
  let tx = 0;
  let limited = false;
  for (const item of array.items) {
    if (limited) break;
    if (typeof item === 'number') {
      tx += (-item / TJ_NUMBER_SCALE) * fontSize * horizontalScale;
      continue;
    }
    if (!isStringOperand(item)) continue;
    for (const code of item.bytes) {
      if (count >= remaining) {
        limited = true;
        break;
      }
      const advance = font.advance(code);
      const displacement =
        (advance * fontSize + charSpacing + (code === SPACE_CODE ? wordSpacing : 0)) *
        horizontalScale;
      codes[count] = code;
      offsets[count] = tx;
      count += 1;
      textObject.glyphCount += 1;
      tx += displacement;
    }
  }
  if (limited) reportGlyphLimit(context);
  if (count > 0) {
    emitRun(
      context,
      font,
      capacity === count ? codes : codes.slice(0, count),
      capacity === count ? offsets : offsets.slice(0, count),
      startMatrix,
      fontSize,
      horizontalScale,
      rise,
    );
  }
  if (tx !== 0) textObject.matrix = multiply(translationMatrix(tx, 0), startMatrix);
}
