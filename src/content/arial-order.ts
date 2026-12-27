import type { UnicodeFallbackFont } from '../fonts/standard-fonts.ts';
import type { CidMetrics } from './cid-metrics.ts';

const ARIAL_NAME = /^(?:[A-Z]{6}\+)?Arial(?:MT)?(?:[,-](?:Bold|Italic|BoldItalic)(?:MT)?)?$/;
const RANGES = [
  { first: 0x3, last: 0x61, codePoint: 0x20 },
  { first: 0x23a, last: 0x279, codePoint: 0x410 },
] as const;
const UNLISTED_CID = 0xffff;
const WIDTH_TOLERANCE = 0.0015;
const MIN_PROVEN_GLYPHS = 8;
const MIN_PROVEN_WIDTHS = 4;

export function isArialName(name: string | undefined): boolean {
  return name !== undefined && ARIAL_NAME.test(name);
}

export function arialOrderText(cid: number): string | undefined {
  const range = RANGES.find(({ first, last }) => cid >= first && cid <= last);
  return range === undefined
    ? undefined
    : String.fromCodePoint(range.codePoint + cid - range.first);
}

export function provesArialOrder(fallback: UnicodeFallbackFont, metrics: CidMetrics): boolean {
  const unlisted = metrics.horizontalWidth(UNLISTED_CID);
  const widths = new Set<number>();
  let proven = 0;
  for (const { first, last } of RANGES) {
    for (let cid = first; cid <= last; cid++) {
      const declared = metrics.horizontalWidth(cid);
      if (declared === unlisted) continue;
      const found = fallback.glyphForUnicode(arialOrderText(cid) ?? '');
      if (found === undefined) return false;
      const natural = found.font.advanceWidth(found.glyph) / found.font.unitsPerEm;
      if (Math.abs(natural - declared) > WIDTH_TOLERANCE) return false;
      widths.add(declared);
      proven++;
    }
  }
  return proven >= MIN_PROVEN_GLYPHS && widths.size >= MIN_PROVEN_WIDTHS;
}
