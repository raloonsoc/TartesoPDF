import type { FieldGlyph } from './field-font.ts';
import { type AppearanceBuilder, formatNumber, hexString } from './generated-appearance.ts';

export const LINE_HEIGHT = 1.15;
export const ASCENT = 0.8;
export const DESCENT = 0.2;
export const TEXT_PADDING = 2;
export const MIN_AUTO_SIZE = 4;
export const MAX_AUTO_SIZE = 12;

export type TextStyle = { readonly size: number; readonly color: string };

export function textWidth(glyphs: readonly FieldGlyph[], size: number): number {
  let width = 0;
  for (const glyph of glyphs) width += glyph.advance;
  return width * size;
}

export function alignedStart(
  quadding: number,
  available: number,
  width: number,
  padding: number,
): number {
  if (quadding === 1) return (available - width) / 2;
  if (quadding === 2) return available - padding - width;
  return padding;
}

export function writeTextLine(
  builder: AppearanceBuilder,
  glyphs: readonly FieldGlyph[],
  style: TextStyle,
  x: number,
  y: number,
): void {
  if (glyphs.length === 0) return;
  builder.write('BT');
  builder.write(style.color);
  builder.operator('Td', x, y);
  let start = 0;
  while (start < glyphs.length) {
    const font = glyphs[start]?.font;
    if (font === undefined) break;
    let end = start;
    let codes = '';
    while (glyphs[end]?.font === font) {
      codes += hexString(glyphs[end]?.code ?? []);
      end += 1;
    }
    builder.write(`/${builder.fontName(font)} ${formatNumber(style.size)} Tf <${codes}> Tj`);
    start = end;
  }
  builder.write('ET');
}
