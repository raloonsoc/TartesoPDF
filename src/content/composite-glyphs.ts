import type { FontProgram } from '../fonts/font-program.ts';
import { cmapSource } from '../fonts/simple-outline.ts';
import { glyphForUnicodeCodePoint, singleCodePoint } from '../fonts/simple-truetype.ts';
import type { CidMetrics } from './cid-metrics.ts';
import type { CidTextSource } from './cid-text.ts';
import type { CidToGidMap } from './cid-to-gid-map.ts';

const CODE_LENGTH = 2;
const SAMPLED_CIDS = 512;
const UNLISTED_CID = 0xffff;
const WIDTH_TOLERANCE = 0.0015;
const MIN_MATCHED_WIDTHS = 16;
const DECIDING_WIDTHS = 32;
const MAX_MISMATCHED_SHARE = 0.05;
const MAX_DIRECT_SHARE = 0.5;

type OutlineProgram = Extract<FontProgram, { kind: 'outline' }>;

export type CompositeGlyphsOptions = {
  readonly cidToGidMap: CidToGidMap;
  readonly texts: Pick<CidTextSource, 'mappedText'>;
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
    const codePoint = singleCodePoint(this.options.texts.mappedText(code, length));
    if (codePoint === undefined) return undefined;
    const source = cmapSource(program.font, program.cmaps);
    return glyphForUnicodeCodePoint(source, codePoint) || undefined;
  }

  private widthsFollowUnicode(program: OutlineProgram): boolean {
    if (program.cmaps.length === 0) return false;
    const { metrics, cidFor, advance } = this.options;
    const unlisted = metrics.horizontalWidth(UNLISTED_CID);
    const fits = (glyph: number, declared: number) => {
      const natural = program.advances?.(glyph) ?? advance(program, glyph) ?? Number.NaN;
      return Math.abs(natural - declared) <= WIDTH_TOLERANCE;
    };
    let matched = 0;
    let mismatched = 0;
    let direct = 0;
    const decided = () =>
      matched + mismatched >= DECIDING_WIDTHS ||
      mismatched > DECIDING_WIDTHS * MAX_MISMATCHED_SHARE ||
      direct >= DECIDING_WIDTHS * MAX_DIRECT_SHARE;
    for (let cid = 1; cid <= SAMPLED_CIDS && !decided(); cid++) {
      const declared = metrics.horizontalWidth(cid);
      if (declared === unlisted || cidFor(cid, CODE_LENGTH) !== cid) continue;
      const glyph = this.unicodeGlyph(program, cid, CODE_LENGTH);
      if (glyph === undefined) continue;
      const followsUnicode = fits(glyph, declared);
      if (followsUnicode) matched++;
      else mismatched++;
      if (glyph === cid ? followsUnicode : fits(cid, declared)) direct++;
    }
    return (
      matched >= MIN_MATCHED_WIDTHS &&
      mismatched <= matched * MAX_MISMATCHED_SHARE &&
      direct < matched * MAX_DIRECT_SHARE
    );
  }
}
