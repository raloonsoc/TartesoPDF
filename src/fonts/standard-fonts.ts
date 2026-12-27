import { baseEncoding } from './encodings.ts';
import { type FallbackAssetId, readFallbackAsset } from './fallback-assets.ts';
import { unicodeForGlyphName } from './glyph-names.ts';
import { glyphForUnicodeCodePoint } from './simple-truetype.ts';
import {
  builtInEncodingName,
  builtInEncodingUnicode,
  builtInEncodingUnicodeForName,
  builtInWidth,
  type StandardBuiltInEncoding,
  symbolOrDingbatUnicodeForName,
} from './standard-encodings.ts';
import { type TrueTypeFont, parseTrueType } from './truetype.ts';

export type StandardFallbackFont = {
  readonly builtInEncoding: StandardBuiltInEncoding | undefined;
  unicodeForCode(
    code: number,
    names: readonly (string | undefined)[] | undefined,
  ): string | undefined;
  glyphForCode(
    code: number,
    names: readonly (string | undefined)[] | undefined,
  ): FallbackGlyph | undefined;
  advanceForCode(
    code: number,
    names: readonly (string | undefined)[] | undefined,
  ): number | undefined;
  glyphForUnicode(text: string): FallbackGlyph | undefined;
};

export type FallbackGlyph = {
  readonly font: TrueTypeFont;
  readonly glyph: number;
};

export type StandardFallbackRequest = {
  readonly names: readonly (string | undefined)[];
  readonly descriptorName: string | undefined;
  readonly flags: number | undefined;
  readonly fontWeight: number | undefined;
  readonly italicAngle: number | undefined;
};

type TextFamily = 'sans' | 'serif' | 'mono';
type Family = TextFamily | 'symbol' | 'dingbats';
type TextStyle = 'regular' | 'bold' | 'italic' | 'boldItalic';

const FLAG_FIXED_PITCH = 1;
const FLAG_SERIF = 2;
const FLAG_ITALIC = 64;
const FLAG_FORCE_BOLD = 1 << 18;
const BOLD_WEIGHT_THRESHOLD = 600;
const CODE_LIMIT = 256;
const WIDTH_UNITS = 1000;
const MAX_UNICODE = 0x10ffff;
const SURROGATE_START = 0xd800;
const SURROGATE_END = 0xdfff;
const MAX_FONT_NAME_LENGTH = 256;
const SUBSET_PREFIX = /^[A-Z]{6}\+/;
const NON_ALPHANUMERIC = /[^a-z0-9]/g;

const SYMBOL_DRAWING_ALIAS_NAMES: ReadonlyMap<string, number> = new Map([
  ['radicalex', 0x203e],
  ['arrowvertex', 0x23d0],
  ['arrowhorizex', 0x23af],
  ['parenlefttp', 0x239b],
  ['parenleftex', 0x239c],
  ['parenleftbt', 0x239d],
  ['parenrighttp', 0x239e],
  ['parenrightex', 0x239f],
  ['parenrightbt', 0x23a0],
  ['bracketlefttp', 0x23a1],
  ['bracketleftex', 0x23a2],
  ['bracketleftbt', 0x23a3],
  ['bracketrighttp', 0x23a4],
  ['bracketrightex', 0x23a5],
  ['bracketrightbt', 0x23a6],
  ['bracelefttp', 0x23a7],
  ['braceleftmid', 0x23a8],
  ['braceleftbt', 0x23a9],
  ['braceex', 0x23aa],
  ['bracerighttp', 0x23ab],
  ['bracerightmid', 0x23ac],
  ['bracerightbt', 0x23ad],
  ['integralex', 0x23ae],
  ['registerserif', 0x00ae],
  ['copyrightserif', 0x00a9],
  ['trademarkserif', 0x2122],
  ['registersans', 0x00ae],
  ['copyrightsans', 0x00a9],
  ['trademarksans', 0x2122],
]);

const FAMILY_ASSETS: Readonly<Record<TextFamily, Readonly<Record<TextStyle, FallbackAssetId>>>> = {
  sans: {
    regular: 'LiberationSans-Regular',
    bold: 'LiberationSans-Bold',
    italic: 'LiberationSans-Italic',
    boldItalic: 'LiberationSans-BoldItalic',
  },
  serif: {
    regular: 'LiberationSerif-Regular',
    bold: 'LiberationSerif-Bold',
    italic: 'LiberationSerif-Italic',
    boldItalic: 'LiberationSerif-BoldItalic',
  },
  mono: {
    regular: 'LiberationMono-Regular',
    bold: 'LiberationMono-Bold',
    italic: 'LiberationMono-Italic',
    boldItalic: 'LiberationMono-BoldItalic',
  },
};

const SYMBOL_CHAIN: readonly FallbackAssetId[] = [
  'NotoSansMath-Regular',
  'NotoSansSymbols',
  'NotoSansSymbols2-Regular',
  'LiberationSans-Regular',
];

const DINGBATS_CHAIN: readonly FallbackAssetId[] = [
  'NotoSansSymbols2-Regular',
  'NotoSansSymbols',
  'NotoSansMath-Regular',
];

const parsedFonts = new Map<FallbackAssetId, TrueTypeFont>();

function loadTrueTypeAsset(asset: FallbackAssetId): TrueTypeFont {
  const cached = parsedFonts.get(asset);
  if (cached !== undefined) return cached;
  const font = parseTrueType(readFallbackAsset(asset));
  parsedFonts.set(asset, font);
  return font;
}

function stripSubsetPrefix(name: string): string {
  return name.replace(SUBSET_PREFIX, '');
}

function compactName(name: string): string {
  return stripSubsetPrefix(name).toLowerCase().replace(NON_ALPHANUMERIC, '');
}

function familyFromName(name: string): Family | undefined {
  const compact = compactName(name);
  if (
    compact === 'symbol' ||
    compact === 'symbolmt' ||
    compact === 'symbolps' ||
    compact === 'standardsymbols' ||
    compact === 'standardsymbolsl'
  ) {
    return 'symbol';
  }
  if (
    compact === 'zapfdingbats' ||
    compact === 'zapfdingbatsitc' ||
    compact === 'zapfdingbatsmt' ||
    compact === 'dingbats'
  ) {
    return 'dingbats';
  }
  if (
    compact.startsWith('helvetica') ||
    compact.startsWith('arial') ||
    compact.startsWith('liberationsans') ||
    compact.startsWith('nimbussan')
  ) {
    return 'sans';
  }
  if (
    compact.startsWith('times') ||
    compact.startsWith('liberationserif') ||
    compact.startsWith('nimbusrom')
  ) {
    return 'serif';
  }
  if (
    compact.startsWith('courier') ||
    compact.startsWith('liberationmono') ||
    compact.startsWith('nimbusmon')
  ) {
    return 'mono';
  }
  return undefined;
}

function isFiniteNumber(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value);
}

function styleFromName(name: string): { readonly bold: boolean; readonly italic: boolean } {
  const lower = stripSubsetPrefix(name).toLowerCase();
  return {
    bold:
      lower.includes('bold') ||
      lower.includes('black') ||
      lower.includes('heavy') ||
      lower.includes('demi'),
    italic: lower.includes('ital') || lower.includes('obl'),
  };
}

function singleCodePoint(text: string): number | undefined {
  const first = text.codePointAt(0);
  if (first === undefined) return undefined;
  const expectedLength = first > 0xffff ? 2 : 1;
  if (text.length !== expectedLength) return undefined;
  if (first >= SURROGATE_START && first <= SURROGATE_END) return undefined;
  if (first < 0 || first > MAX_UNICODE) return undefined;
  return first;
}

function unicodeForFallbackName(
  name: string,
  preferredBuiltIn: StandardBuiltInEncoding | undefined,
): string | undefined {
  if (preferredBuiltIn !== undefined) {
    const builtIn = builtInEncodingUnicodeForName(preferredBuiltIn, name);
    if (builtIn !== undefined) return builtIn;
  }
  return unicodeForGlyphName(name) ?? symbolOrDingbatUnicodeForName(name);
}

function builtInCodeUnicode(
  kind: StandardBuiltInEncoding,
  code: number,
  names: readonly (string | undefined)[] | undefined,
): string | undefined {
  if (!Number.isInteger(code) || code < 0 || code >= CODE_LIMIT) return undefined;
  const provided = names?.[code];
  if (provided !== undefined && provided.length > 0) {
    return unicodeForFallbackName(provided, kind);
  }
  return builtInEncodingUnicode(kind, code);
}

function createStandardFallback(
  chain: readonly FallbackAssetId[],
  builtInEncoding: StandardBuiltInEncoding | undefined,
): StandardFallbackFont {
  const glyphCache = new Map<number, FallbackGlyph | undefined>();
  const advanceCache = new Map<number, number | undefined>();
  let cachedNames: readonly (string | undefined)[] | undefined;
  let namesCached = false;

  function prepareCache(names: readonly (string | undefined)[] | undefined): void {
    if (namesCached && cachedNames === names) return;
    glyphCache.clear();
    advanceCache.clear();
    cachedNames = names;
    namesCached = true;
  }

  function glyphForUnicodeUncached(text: string): FallbackGlyph | undefined {
    const codePoint = singleCodePoint(text);
    if (codePoint === undefined) return undefined;
    for (const asset of chain) {
      const font = loadTrueTypeAsset(asset);
      const glyph = glyphForUnicodeCodePoint(font, codePoint);
      if (glyph !== 0) return { font, glyph };
    }
    return undefined;
  }

  function unicodeForCode(
    code: number,
    names: readonly (string | undefined)[] | undefined,
  ): string | undefined {
    if (!Number.isInteger(code) || code < 0 || code >= CODE_LIMIT) return undefined;
    if (builtInEncoding !== undefined) return builtInCodeUnicode(builtInEncoding, code, names);
    const provided = names?.[code];
    const name =
      provided !== undefined && provided.length > 0
        ? provided
        : baseEncoding('StandardEncoding')[code];
    if (name === undefined) return undefined;
    return unicodeForFallbackName(name, undefined);
  }

  function glyphForCode(
    code: number,
    names: readonly (string | undefined)[] | undefined,
  ): FallbackGlyph | undefined {
    if (!Number.isInteger(code) || code < 0 || code >= CODE_LIMIT) return undefined;
    prepareCache(names);
    if (glyphCache.has(code)) return glyphCache.get(code);
    const unicode = unicodeForCode(code, names);
    let glyph = unicode === undefined ? undefined : glyphForUnicodeUncached(unicode);
    if (glyph === undefined && builtInEncoding === 'Symbol') {
      const provided = names?.[code];
      const glyphName =
        provided !== undefined && provided.length > 0
          ? provided
          : builtInEncodingName('Symbol', code);
      const alias = glyphName === undefined ? undefined : SYMBOL_DRAWING_ALIAS_NAMES.get(glyphName);
      if (alias !== undefined) glyph = glyphForUnicodeUncached(String.fromCodePoint(alias));
    }
    if (glyph === undefined && builtInEncoding === undefined) {
      const provided = names?.[code];
      const name =
        provided !== undefined && provided.length > 0
          ? provided
          : baseEncoding('StandardEncoding')[code];
      const asset = chain[0];
      if (name !== undefined && asset !== undefined) {
        const font = loadTrueTypeAsset(asset);
        const fromPost = font.glyphForName(name);
        if (fromPost !== undefined && fromPost !== 0) glyph = { font, glyph: fromPost };
      }
    }
    glyphCache.set(code, glyph);
    return glyph;
  }

  function advanceForCode(
    code: number,
    names: readonly (string | undefined)[] | undefined,
  ): number | undefined {
    if (!Number.isInteger(code) || code < 0 || code >= CODE_LIMIT) return undefined;
    prepareCache(names);
    if (advanceCache.has(code)) return advanceCache.get(code);
    if (builtInEncoding !== undefined) {
      const standard = builtInWidth(builtInEncoding, code, names?.[code]);
      if (standard !== undefined) {
        const advance = standard / WIDTH_UNITS;
        advanceCache.set(code, advance);
        return advance;
      }
    }
    const glyph = glyphForCode(code, names);
    let width: number | undefined;
    if (glyph !== undefined) {
      const rounded = (glyph.font.advanceWidth(glyph.glyph) * WIDTH_UNITS) / glyph.font.unitsPerEm;
      width = Math.round(rounded) / WIDTH_UNITS;
    }
    advanceCache.set(code, width);
    return width;
  }

  return {
    builtInEncoding,
    unicodeForCode,
    glyphForCode,
    advanceForCode,
    glyphForUnicode: glyphForUnicodeUncached,
  };
}

export function resolveStandardFallback(
  request: StandardFallbackRequest,
): StandardFallbackFont | undefined {
  const candidateNames: string[] = [];
  for (const name of [...request.names, request.descriptorName]) {
    if (name !== undefined && name.length > 0 && name.length <= MAX_FONT_NAME_LENGTH) {
      candidateNames.push(name);
    }
  }
  let family: Family | undefined;
  for (const name of candidateNames) {
    const detected = familyFromName(name);
    if (detected !== undefined) {
      family = detected;
      break;
    }
  }
  const flags = isFiniteNumber(request.flags) ? request.flags : undefined;
  if (family === undefined && flags !== undefined) {
    if ((flags & FLAG_FIXED_PITCH) !== 0) family = 'mono';
    else if ((flags & FLAG_SERIF) !== 0) family = 'serif';
  }
  if (family === undefined) return undefined;

  if (family === 'symbol') return createStandardFallback(SYMBOL_CHAIN, 'Symbol');
  if (family === 'dingbats') return createStandardFallback(DINGBATS_CHAIN, 'ZapfDingbats');

  let nameBold = false;
  let nameItalic = false;
  for (const name of candidateNames) {
    const style = styleFromName(name);
    nameBold ||= style.bold;
    nameItalic ||= style.italic;
  }
  const descriptorBold =
    (isFiniteNumber(request.fontWeight) && request.fontWeight >= BOLD_WEIGHT_THRESHOLD) ||
    (flags !== undefined && (flags & FLAG_FORCE_BOLD) !== 0);
  const descriptorItalic =
    (isFiniteNumber(request.italicAngle) && Math.abs(request.italicAngle) > 0) ||
    (flags !== undefined && (flags & FLAG_ITALIC) !== 0);
  const bold = nameBold || descriptorBold;
  const italic = nameItalic || descriptorItalic;
  const style: TextStyle = bold ? (italic ? 'boldItalic' : 'bold') : italic ? 'italic' : 'regular';
  const asset = FAMILY_ASSETS[family][style];
  return createStandardFallback([asset], undefined);
}
