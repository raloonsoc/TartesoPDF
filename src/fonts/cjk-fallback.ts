import type { CidCollection } from './cid-unicode.ts';
import { type FallbackAssetId, readFallbackAsset } from './fallback-assets.ts';
import { FontError } from './font-error.ts';
import { parseFontProgram } from './font-program.ts';
import { parseVerticalSubstitutions } from './gsub-vertical.ts';
import { readSfntTables } from './sfnt.ts';
import { cmapSource } from './simple-outline.ts';
import { glyphForUnicodeCodePoint } from './simple-truetype.ts';
import type { UnicodeFallbackFont } from './standard-fonts.ts';

const ASSETS: Readonly<Record<CidCollection, FallbackAssetId>> = {
  Japan1: 'NotoSansJP-Regular',
  GB1: 'NotoSansSC-Regular',
  CNS1: 'NotoSansTC-Regular',
  Korea1: 'NotoSansKR-Regular',
};

const SUPPLEMENTARY_START = 0x10000;

type CjkProgram = {
  readonly bytes: Uint8Array;
  readonly horizontal: UnicodeFallbackFont;
};

const programs = new Map<CidCollection, CjkProgram>();
const verticals = new Map<CidCollection, UnicodeFallbackFont>();

function loadProgram(collection: CidCollection): CjkProgram {
  const cached = programs.get(collection);
  if (cached !== undefined) return cached;
  const asset = ASSETS[collection];
  const bytes = readFallbackAsset(asset);
  const program = parseFontProgram(bytes);
  if (program.kind !== 'outline') {
    throw new FontError(`La fuente de repuesto ${asset} no tiene contornos CFF`);
  }
  const source = cmapSource(program.font, program.cmaps);
  const horizontal: UnicodeFallbackFont = {
    glyphForUnicode(text) {
      const codePoint = text.codePointAt(0);
      if (codePoint === undefined) return undefined;
      if (text.length !== (codePoint < SUPPLEMENTARY_START ? 1 : 2)) return undefined;
      const glyph = glyphForUnicodeCodePoint(source, codePoint);
      return glyph === 0 ? undefined : { font: program.font, glyph };
    },
  };
  const loaded = { bytes, horizontal };
  programs.set(collection, loaded);
  return loaded;
}

function loadVertical(collection: CidCollection): UnicodeFallbackFont {
  const cached = verticals.get(collection);
  if (cached !== undefined) return cached;
  const { bytes, horizontal } = loadProgram(collection);
  const table = readSfntTables(bytes).get('GSUB');
  const substitute = table === undefined ? undefined : parseVerticalSubstitutions(table);
  const font: UnicodeFallbackFont = {
    glyphForUnicode(text) {
      const found = horizontal.glyphForUnicode(text);
      if (found === undefined || substitute === undefined) return found;
      return { font: found.font, glyph: substitute(found.glyph) };
    },
  };
  verticals.set(collection, font);
  return font;
}

export function resolveCjkFallback(
  collection: CidCollection,
  vertical: boolean,
): UnicodeFallbackFont {
  return {
    glyphForUnicode(text) {
      const font = vertical ? loadVertical(collection) : loadProgram(collection).horizontal;
      return font.glyphForUnicode(text);
    },
  };
}
