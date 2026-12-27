import type { CidCollection } from './cid-unicode.ts';
import { type FallbackAssetId, readFallbackAsset } from './fallback-assets.ts';
import { FontError } from './font-error.ts';
import { parseFontProgram } from './font-program.ts';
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

const fonts = new Map<CidCollection, UnicodeFallbackFont>();

function loadFont(asset: FallbackAssetId): UnicodeFallbackFont {
  const program = parseFontProgram(readFallbackAsset(asset));
  if (program.kind !== 'outline') {
    throw new FontError(`La fuente de repuesto ${asset} no tiene contornos CFF`);
  }
  const source = cmapSource(program.font, program.cmaps);
  return {
    glyphForUnicode(text) {
      const codePoint = text.codePointAt(0);
      if (codePoint === undefined) return undefined;
      if (text.length !== (codePoint < SUPPLEMENTARY_START ? 1 : 2)) return undefined;
      const glyph = glyphForUnicodeCodePoint(source, codePoint);
      return glyph === 0 ? undefined : { font: program.font, glyph };
    },
  };
}

export function resolveCjkFallback(collection: CidCollection): UnicodeFallbackFont {
  const cached = fonts.get(collection);
  if (cached !== undefined) return cached;
  const asset = ASSETS[collection];
  let font: UnicodeFallbackFont | undefined;
  const deferred: UnicodeFallbackFont = {
    glyphForUnicode(text) {
      font ??= loadFont(asset);
      return font.glyphForUnicode(text);
    },
  };
  fonts.set(collection, deferred);
  return deferred;
}
