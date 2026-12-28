import type { UnicodeFallbackFont } from '../fonts/standard-fonts.ts';
import type { CidMetrics } from './cid-metrics.ts';

const ARIAL_NAME = /^(?:[A-Z]{6}\+)?Arial(?:MT)?(?:[,-](?:Bold|Italic|BoldItalic)(?:MT)?)?$/;
const RANGES = [
  { first: 0x3, last: 0x61, codePoint: 0x20 },
  { first: 0x23a, last: 0x279, codePoint: 0x410 },
] as const;
const WIDTH_TOLERANCE = 0.0015;
const MIN_PROVEN_GLYPHS = 8;
const MIN_PROVEN_WIDTHS = 4;

export function isArialName(name: string | undefined): boolean {
  return name !== undefined && ARIAL_NAME.test(name);
}

type ArialRange = (typeof RANGES)[number];

export type GlyphOrderText = (cid: number) => string | undefined;

function textIn(ranges: readonly ArialRange[], cid: number): string | undefined {
  const range = ranges.find(({ first, last }) => cid >= first && cid <= last);
  return range === undefined
    ? undefined
    : String.fromCodePoint(range.codePoint + cid - range.first);
}

export function provenArialOrder(
  fallback: UnicodeFallbackFont,
  metrics: CidMetrics,
): GlyphOrderText | undefined {
  const proven: ArialRange[] = [];
  for (const range of RANGES) {
    const widths = new Set<number>();
    let matched = 0;
    for (let cid = range.first; cid <= range.last; cid++) {
      if (!metrics.declaresWidth(cid)) continue;
      const declared = metrics.horizontalWidth(cid);
      const found = fallback.glyphForUnicode(textIn(RANGES, cid) ?? '');
      if (found === undefined) return undefined;
      const natural = found.font.advanceWidth(found.glyph) / found.font.unitsPerEm;
      if (Math.abs(natural - declared) > WIDTH_TOLERANCE) return undefined;
      widths.add(declared);
      matched++;
    }
    if (matched >= MIN_PROVEN_GLYPHS && widths.size >= MIN_PROVEN_WIDTHS) proven.push(range);
  }
  return proven.length === 0 ? undefined : (cid) => textIn(proven, cid);
}
