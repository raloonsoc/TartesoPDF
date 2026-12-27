import { baseEncoding } from './encodings.ts';
import type { OutlineFont } from './outline-font.ts';
import { type CmapGlyphSource, glyphThroughCmap, type SimpleEncoding } from './simple-truetype.ts';
import type { CmapTable } from './cmap.ts';

const MAX_CODE = 255;

function nameForCode(encoding: SimpleEncoding, code: number): string | undefined {
  const names = encoding.names;
  if (names === undefined) {
    return encoding.symbolic ? undefined : baseEncoding('StandardEncoding')[code];
  }
  const provided = names[code];
  if (provided !== undefined && provided.length > 0) return provided;
  if (!encoding.symbolic) return baseEncoding('StandardEncoding')[code];
  return undefined;
}

function glyphFromOutline(
  font: OutlineFont,
  encoding: SimpleEncoding,
  hasEncoding: boolean,
  code: number,
): number {
  if (!Number.isInteger(code) || code < 0 || code > MAX_CODE) return 0;
  if (!hasEncoding) {
    const builtIn = font.glyphForEncodingCode(code);
    return Math.max(builtIn, 0);
  }
  const name = nameForCode(encoding, code);
  if (name !== undefined) {
    const glyph = font.glyphForName(name);
    return glyph !== undefined && glyph > 0 ? glyph : 0;
  }
  const builtIn = font.glyphForEncodingCode(code);
  return Math.max(builtIn, 0);
}

export function cmapSource(font: OutlineFont, cmaps: readonly CmapTable[]): CmapGlyphSource {
  return { cmaps, glyphCount: font.glyphCount, glyphForName: () => undefined };
}

export function glyphForOutlineCode(
  font: OutlineFont,
  cmaps: readonly CmapTable[],
  encoding: SimpleEncoding,
  hasEncoding: boolean,
  code: number,
): number {
  const throughCmap =
    cmaps.length === 0 ? 0 : glyphThroughCmap(cmapSource(font, cmaps), encoding, code);
  const trusted = font.reliableNames && (hasEncoding || font.reliableEncoding);
  if (trusted) return glyphFromOutline(font, encoding, hasEncoding, code) || throughCmap;
  return (
    throughCmap ||
    Math.max(font.glyphForEncodingCode(code), 0) ||
    glyphFromOutline(font, encoding, hasEncoding, code)
  );
}
