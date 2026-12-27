import type { CidCollection } from './cid-unicode.ts';
import { isCjkText, REGION_ORDER, regionFromName, regionFromTexts } from './cjk-region.ts';
import type { CjkStyle } from './cjk-style.ts';
import { serifEmboldening } from './cjk-weight.ts';
import { type FallbackAssetId, readFallbackAsset } from './fallback-assets.ts';
import { FontError } from './font-error.ts';
import { parseFontProgram } from './font-program.ts';
import { parseVerticalSubstitutions } from './gsub-vertical.ts';
import { readSfntTables } from './sfnt.ts';
import { cmapSource } from './simple-outline.ts';
import { glyphForUnicodeCodePoint } from './simple-truetype.ts';
import type { FallbackGlyph, UnicodeFallbackFont } from './standard-fonts.ts';

const ASSETS: Readonly<Record<CjkStyle, Readonly<Record<CidCollection, FallbackAssetId>>>> = {
  sans: {
    Japan1: 'NotoSansJP-Regular',
    GB1: 'NotoSansSC-Regular',
    CNS1: 'NotoSansTC-Regular',
    Korea1: 'NotoSansKR-Regular',
  },
  serif: {
    Japan1: 'NotoSerifJP-Regular',
    GB1: 'NotoSerifSC-Regular',
    CNS1: 'NotoSerifTC-Regular',
    Korea1: 'NotoSerifKR-Regular',
  },
};

const SUPPLEMENTARY_START = 0x10000;

type CjkProgram = {
  readonly bytes: Uint8Array;
  readonly horizontal: UnicodeFallbackFont;
};

const programs = new Map<FallbackAssetId, CjkProgram>();
const verticals = new Map<FallbackAssetId, UnicodeFallbackFont>();

function loadProgram(asset: FallbackAssetId): CjkProgram {
  const cached = programs.get(asset);
  if (cached !== undefined) return cached;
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
  programs.set(asset, loaded);
  return loaded;
}

function loadVertical(asset: FallbackAssetId): UnicodeFallbackFont {
  const cached = verticals.get(asset);
  if (cached !== undefined) return cached;
  const { bytes, horizontal } = loadProgram(asset);
  const table = readSfntTables(bytes).get('GSUB');
  const substitute = table === undefined ? undefined : parseVerticalSubstitutions(table);
  const font: UnicodeFallbackFont = {
    glyphForUnicode(text) {
      const found = horizontal.glyphForUnicode(text);
      if (found === undefined || substitute === undefined) return found;
      return { font: found.font, glyph: substitute(found.glyph) };
    },
  };
  verticals.set(asset, font);
  return font;
}

export type CjkLook = {
  readonly style: CjkStyle;
  readonly vertical: boolean;
  readonly emboldening: number;
};

type RegionLookup = (region: CidCollection, text: string) => FallbackGlyph | undefined;

function styleLookup(style: CjkStyle, { vertical, emboldening }: CjkLook): RegionLookup {
  const stroke = style === 'serif' ? serifEmboldening(emboldening) : emboldening;
  return (region, text) => {
    const asset = ASSETS[style][region];
    const font = vertical ? loadVertical(asset) : loadProgram(asset).horizontal;
    const found = font.glyphForUnicode(text);
    return found === undefined || stroke === 0 ? found : { ...found, emboldening: stroke };
  };
}

type RegionLookups = {
  readonly own: RegionLookup;
  readonly other: RegionLookup;
};

function regionLookups(look: CjkLook): RegionLookups {
  const sans = styleLookup('sans', look);
  if (look.style === 'sans') return { own: sans, other: sans };
  const serif = styleLookup('serif', look);
  return { own: (region, text) => serif(region, text) ?? sans(region, text), other: sans };
}

function inOtherRegion(
  lookup: RegionLookup,
  preferred: CidCollection,
  text: string,
): FallbackGlyph | undefined {
  for (const region of REGION_ORDER) {
    const found = region === preferred ? undefined : lookup(region, text);
    if (found !== undefined) return found;
  }
  return undefined;
}

function reportsMissing(text: string): boolean {
  return isCjkText(text) && [...text].length === 1;
}

export function resolveCjkFallback(collection: CidCollection, look: CjkLook): UnicodeFallbackFont {
  const { own, other } = regionLookups(look);
  return {
    glyphForUnicode(text) {
      const found = own(collection, text);
      if (found !== undefined || !isCjkText(text)) return found;
      return inOtherRegion(other, collection, text);
    },
    reportsMissing,
  };
}

export type ExtendedFallbackOptions = CjkLook & {
  readonly latin: UnicodeFallbackFont | undefined;
  readonly names: readonly (string | undefined)[];
  readonly texts: () => Iterable<string>;
};

export function extendWithCjk(options: ExtendedFallbackOptions): UnicodeFallbackFont {
  const named = regionFromName(options.names);
  const { own, other } = regionLookups(options);
  let fromTexts: CidCollection | undefined;
  return {
    glyphForUnicode(text) {
      const latin = options.latin?.glyphForUnicode(text);
      if (latin !== undefined || !isCjkText(text)) return latin;
      const preferred = named === undefined ? undefined : own(named, text);
      if (preferred !== undefined) return preferred;
      fromTexts ??= regionFromTexts(options.texts());
      const fromRegion = named === undefined ? own : other;
      return fromRegion(fromTexts, text) ?? inOtherRegion(other, fromTexts, text);
    },
    reportsMissing,
  };
}
