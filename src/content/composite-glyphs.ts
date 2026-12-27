import type { FontProgram } from '../fonts/font-program.ts';
import { cmapSource } from '../fonts/simple-outline.ts';
import { glyphForUnicodeCodePoint } from '../fonts/simple-truetype.ts';
import type { CidMetrics } from './cid-metrics.ts';
import type { CidTextSource } from './cid-text.ts';
import type { CidToGidMap } from './cid-to-gid-map.ts';

const CODE_LENGTH = 2;
const SAMPLED_CIDS = 512;
const UNLISTED_CID = 0xffff;
const WIDTH_TOLERANCE = 0.0015;
const MIN_MATCHED_WIDTHS = 16;
const MAX_MISMATCHED_SHARE = 0.05;
const MAX_DIRECT_SHARE = 0.5;

type OutlineProgram = Extract<FontProgram, { kind: 'outline' }>;

export type CompositeGlyphsOptions = {
  readonly cidToGidMap: CidToGidMap;
  readonly texts: CidTextSource;
  readonly metrics: CidMetrics;
  readonly cidFor: (code: number, length: number) => number;
  readonly advance: (program: FontProgram, glyph: number) => number | undefined;
};

export class CompositeGlyphs {
  private unicodeAddressed: boolean | undefined;

  constructor(private readonly options: CompositeGlyphsOptions) {}

  glyphFor(program: FontProgram, code: number, length: number): number | undefined {
    const cid = this.options.cidFor(code, length);
    if (program.kind === 'truetype' || this.options.cidToGidMap.remaps()) {
      return this.options.cidToGidMap.glyphForCid(cid);
    }
    if (program.font.isCidKeyed) return program.font.glyphForCid(cid);
    this.unicodeAddressed ??= this.widthsFollowUnicode(program);
    if (!this.unicodeAddressed) return cid;
    return this.unicodeGlyph(program, code, length) ?? cid;
  }

  private unicodeGlyph(program: OutlineProgram, code: number, length: number): number | undefined {
    const codePoint = this.options.texts.mappedText(code, length)?.codePointAt(0);
    if (codePoint === undefined) return undefined;
    return glyphForUnicodeCodePoint(cmapSource(program.font, program.cmaps), codePoint);
  }

  private widthsFollowUnicode(program: OutlineProgram): boolean {
    if (program.cmaps.length === 0) return false;
    const { metrics, cidFor, advance } = this.options;
    const unlisted = metrics.horizontalWidth(UNLISTED_CID);
    const fits = (glyph: number, declared: number) =>
      Math.abs((advance(program, glyph) ?? Number.NaN) - declared) <= WIDTH_TOLERANCE;
    let matched = 0;
    let mismatched = 0;
    let direct = 0;
    for (let cid = 1; cid <= SAMPLED_CIDS; cid++) {
      const declared = metrics.horizontalWidth(cid);
      if (declared === unlisted || cidFor(cid, CODE_LENGTH) !== cid) continue;
      const glyph = this.unicodeGlyph(program, cid, CODE_LENGTH);
      if (glyph === undefined || glyph === 0) continue;
      if (fits(glyph, declared)) matched++;
      else mismatched++;
      if (fits(cid, declared)) direct++;
    }
    return (
      matched >= MIN_MATCHED_WIDTHS &&
      mismatched <= matched * MAX_MISMATCHED_SHARE &&
      direct < matched * MAX_DIRECT_SHARE
    );
  }
}
