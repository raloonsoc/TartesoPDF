import { type FallbackAssetId, readFallbackAsset } from './fallback-assets.ts';
import { parseFontProgram } from './font-program.ts';
import { cmapSource } from './simple-outline.ts';
import { glyphForUnicodeCodePoint } from './simple-truetype.ts';
import type { FallbackFontProgram, FallbackGlyph } from './standard-fonts.ts';

type FallbackFace = FallbackFontProgram & {
  glyphForCodePoint(codePoint: number): number;
  glyphForName(name: string): number | undefined;
};

const MAX_UNICODE = 0x10ffff;
const SURROGATE_START = 0xd800;
const SURROGATE_END = 0xdfff;

const faces = new Map<FallbackAssetId, FallbackFace>();

function loadFallbackFace(asset: FallbackAssetId): FallbackFace {
  const cached = faces.get(asset);
  if (cached !== undefined) return cached;
  const program = parseFontProgram(readFallbackAsset(asset));
  const source =
    program.kind === 'truetype' ? program.font : cmapSource(program.font, program.cmaps);
  const { font } = program;
  const face: FallbackFace = {
    unitsPerEm: font.unitsPerEm,
    glyphCount: font.glyphCount,
    advanceWidth: (glyph) => font.advanceWidth(glyph),
    outline: (glyph) => font.outline(glyph),
    glyphForCodePoint: (codePoint) => glyphForUnicodeCodePoint(source, codePoint),
    glyphForName: (name) => font.glyphForName(name),
  };
  faces.set(asset, face);
  return face;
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

function withStandardAdvance(
  found: FallbackGlyph,
  metrics: FallbackAssetId | undefined,
  standardGlyph: (face: FallbackFace) => number | undefined,
): FallbackGlyph {
  if (metrics === undefined) return found;
  const standardAdvance = () => {
    const face = loadFallbackFace(metrics);
    if (face === found.font) return undefined;
    const glyph = standardGlyph(face);
    if (glyph === undefined || glyph === 0) return undefined;
    return face.advanceWidth(glyph) / face.unitsPerEm;
  };
  return { ...found, standardAdvance };
}

export function glyphFromChain(
  chain: readonly FallbackAssetId[],
  text: string,
  metrics?: FallbackAssetId,
): FallbackGlyph | undefined {
  const codePoint = singleCodePoint(text);
  if (codePoint === undefined) return undefined;
  for (const asset of chain) {
    const font = loadFallbackFace(asset);
    const glyph = font.glyphForCodePoint(codePoint);
    if (glyph === 0) continue;
    return withStandardAdvance({ font, glyph }, metrics, (face) =>
      face.glyphForCodePoint(codePoint),
    );
  }
  return undefined;
}

export function glyphFromNames(
  chain: readonly FallbackAssetId[],
  name: string,
  metrics: FallbackAssetId | undefined,
): FallbackGlyph | undefined {
  for (const asset of chain) {
    const font = loadFallbackFace(asset);
    const glyph = font.glyphForName(name);
    if (glyph === undefined || glyph === 0) continue;
    return withStandardAdvance({ font, glyph }, metrics, (face) => face.glyphForName(name));
  }
  return undefined;
}
