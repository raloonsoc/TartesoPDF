import { baseEncoding } from './encodings.ts';
import { unicodeForGlyphName } from './glyph-names.ts';
import type { TrueTypeFont } from './truetype.ts';

export type SimpleEncoding = {
  readonly symbolic: boolean;
  readonly names: readonly (string | undefined)[] | undefined;
};

const MAX_CODE = 255;
const FIRST_PRINTABLE_CODE = 32;
const PLATFORM_WINDOWS = 3;
const PLATFORM_MACINTOSH = 1;
const SYMBOL_ENCODING = 0;
const UNICODE_ENCODING = 1;
const UNICODE_FULL_ENCODING = 10;
const MAC_ROMAN_ENCODING = 0;
const PLATFORM_UNICODE = 0;
const SYMBOL_PUA_CODES = [0xf000, 0xf100, 0xf200] as const;
const FIRST_CODE_POINT_LENGTH = 1;
const SURROGATE_BLOCK = 0x10000;
const INDEX_NAME = /^g([0-9]{1,5})$/;

let macRomanCodes: ReadonlyMap<string, number> | undefined;

function nameForCode(encoding: SimpleEncoding, code: number): string | undefined {
  const provided = encoding.names?.[code];
  if (provided !== undefined && provided.length > 0) return provided;
  if (!encoding.symbolic) return baseEncoding('StandardEncoding')[code];
  return undefined;
}

function macRomanCodeForName(name: string): number | undefined {
  if (macRomanCodes === undefined) {
    const codes = new Map<string, number>();
    const names = baseEncoding('MacRomanEncoding');
    for (let code = 0; code < names.length; code++) {
      const glyphName = names[code];
      if (glyphName !== undefined && !codes.has(glyphName)) codes.set(glyphName, code);
    }
    macRomanCodes = codes;
  }
  return macRomanCodes.get(name);
}

function lookupCmap(
  font: CmapGlyphSource,
  platform: number,
  encoding: number,
  code: number,
): number {
  for (const cmap of font.cmaps) {
    if (cmap.platform !== platform || cmap.encoding !== encoding) continue;
    const glyph = cmap.glyphFor(code);
    if (glyph !== 0) return glyph;
  }
  return 0;
}

function glyphBySymbolCmap(font: CmapGlyphSource, symbolic: boolean, code: number): number {
  let glyph = lookupCmap(font, PLATFORM_WINDOWS, SYMBOL_ENCODING, code);
  if (glyph !== 0) return glyph;
  for (const prefix of SYMBOL_PUA_CODES) {
    glyph = lookupCmap(font, PLATFORM_WINDOWS, SYMBOL_ENCODING, prefix + code);
    if (glyph !== 0) return glyph;
  }
  glyph = lookupCmap(font, PLATFORM_MACINTOSH, MAC_ROMAN_ENCODING, code);
  if (glyph !== 0 || !symbolic) return glyph;
  return lookupCmap(font, PLATFORM_WINDOWS, UNICODE_ENCODING, code);
}

export function glyphForUnicodeCodePoint(font: CmapGlyphSource, codePoint: number): number {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return 0;
  const glyph = lookupCmap(font, PLATFORM_WINDOWS, UNICODE_ENCODING, codePoint);
  if (glyph !== 0) return glyph;
  for (const cmap of font.cmaps) {
    const mapsUnicode =
      cmap.platform === PLATFORM_UNICODE ||
      (cmap.platform === PLATFORM_WINDOWS && cmap.encoding === UNICODE_FULL_ENCODING);
    if (!mapsUnicode) continue;
    const fallback = cmap.glyphFor(codePoint);
    if (fallback !== 0) return fallback;
  }
  return 0;
}

function glyphByUnicode(font: CmapGlyphSource, unicode: string): number {
  const first = unicode.codePointAt(0);
  if (first === undefined) return 0;
  const firstLength = first >= SURROGATE_BLOCK ? 2 : FIRST_CODE_POINT_LENGTH;
  if (unicode.length !== firstLength) return 0;
  return glyphForUnicodeCodePoint(font, first);
}

function glyphFromPost(font: CmapGlyphSource, encoding: SimpleEncoding, code: number): number {
  const name = nameForCode(encoding, code);
  if (name === undefined) return 0;
  return font.glyphForName(name) ?? 0;
}

function glyphByName(font: CmapGlyphSource, encoding: SimpleEncoding, code: number): number {
  const name = nameForCode(encoding, code);
  if (name === undefined) return 0;
  const unicode = unicodeForGlyphName(name);
  if (unicode !== undefined) {
    const glyph = glyphByUnicode(font, unicode);
    if (glyph !== 0) return glyph;
  }
  const macCode = macRomanCodeForName(name);
  if (macCode !== undefined) {
    const glyph = lookupCmap(font, PLATFORM_MACINTOSH, MAC_ROMAN_ENCODING, macCode);
    if (glyph !== 0) return glyph;
  }
  return font.glyphForName(name) ?? 0;
}

function hasUsableCmap(font: CmapGlyphSource, encoding: SimpleEncoding): boolean {
  const usesNames = encoding.names !== undefined || !encoding.symbolic;
  for (const cmap of font.cmaps) {
    if (cmap.platform === PLATFORM_WINDOWS && cmap.encoding === SYMBOL_ENCODING) return true;
    if (cmap.platform === PLATFORM_MACINTOSH && cmap.encoding === MAC_ROMAN_ENCODING) {
      return true;
    }
    if (usesNames && cmap.platform === PLATFORM_WINDOWS && cmap.encoding === UNICODE_ENCODING) {
      return true;
    }
  }
  return false;
}

export type CmapGlyphSource = Pick<TrueTypeFont, 'cmaps' | 'glyphCount' | 'glyphForName'>;

export function glyphThroughCmap(
  font: CmapGlyphSource,
  encoding: SimpleEncoding,
  code: number,
): number {
  if (!Number.isInteger(code) || code < 0 || code > MAX_CODE) return 0;
  const namesPrimary = !encoding.symbolic && encoding.names !== undefined;
  const primary = namesPrimary
    ? glyphByName(font, encoding, code)
    : glyphBySymbolCmap(font, encoding.symbolic, code);
  if (primary !== 0) return primary;
  const secondary = namesPrimary
    ? glyphBySymbolCmap(font, encoding.symbolic, code)
    : glyphByName(font, encoding, code);
  if (secondary !== 0 || encoding.names !== undefined) return secondary;
  return lookupCmap(font, PLATFORM_WINDOWS, UNICODE_ENCODING, code);
}

export function unicodeThroughCmap(
  font: CmapGlyphSource,
  encoding: SimpleEncoding,
  code: number,
  glyph: number,
): string | undefined {
  if (glyph === 0) return undefined;
  const name = nameForCode(encoding, code);
  const named = name === undefined ? undefined : unicodeForGlyphName(name)?.codePointAt(0);
  for (const codePoint of [named, code]) {
    if (codePoint === undefined || codePoint < FIRST_PRINTABLE_CODE) continue;
    if (glyphForUnicodeCodePoint(font, codePoint) === glyph) {
      return String.fromCodePoint(codePoint);
    }
  }
  return undefined;
}

export function glyphForIndexName(
  font: CmapGlyphSource,
  encoding: SimpleEncoding,
  code: number,
  text: () => string | undefined,
): number | undefined {
  const digits = INDEX_NAME.exec(encoding.names?.[code] ?? '')?.[1];
  if (digits === undefined) return undefined;
  const index = Number(digits);
  if (index === 0) return undefined;
  const codePoint = singleCodePoint(text());
  if (codePoint === undefined) return undefined;
  return glyphForUnicodeCodePoint(font, codePoint) === index ? index : undefined;
}

export function singleCodePoint(text: string | undefined): number | undefined {
  const codePoint = text?.codePointAt(0);
  if (codePoint === undefined || String.fromCodePoint(codePoint) !== text) return undefined;
  return codePoint;
}

export function glyphForCode(
  font: CmapGlyphSource,
  encoding: SimpleEncoding,
  code: number,
): number {
  if (!Number.isInteger(code) || code < 0 || code > MAX_CODE) return 0;
  const glyph = glyphThroughCmap(font, encoding, code);
  if (glyph !== 0) return glyph;
  if (!hasUsableCmap(font, encoding)) {
    const fromPost = glyphFromPost(font, encoding, code);
    if (fromPost !== 0) return fromPost;
    return code < font.glyphCount ? code : 0;
  }
  return 0;
}
