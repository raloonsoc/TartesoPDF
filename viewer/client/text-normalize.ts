import type { GlyphCharRef } from './text-layout.ts';

export type NormalizedToken = {
  readonly char: string;
  readonly refs: readonly GlyphCharRef[] | undefined;
};

export type NormalizedGlyph = {
  readonly text: string;
  readonly glyphIndex: number;
  readonly spaceBefore: boolean;
};

export type NormalizeBudget = {
  remaining: number;
  truncated: boolean;
};

type Cluster = {
  text: string;
  readonly refs: GlyphCharRef[];
  lastCode: number;
};

const WHITESPACE = /\s/;
const COMBINING_MARK = /\p{M}/u;
const FINAL_SIGMA = '\u03c2';
const SIGMA = '\u03c3';
const MAX_CLUSTER_LENGTH = 64;
const COMPATIBILITY_JAMO = /[\u3130-\u318f\uffa0-\uffdc]/u;
const HANGUL_L_START = 0x1100;
const HANGUL_L_END = 0x115f;
const HANGUL_V_START = 0x1160;
const HANGUL_V_END = 0x11a7;
const HANGUL_T_START = 0x11a8;
const HANGUL_T_END = 0x11ff;
const HANGUL_L_EXTENDED_START = 0xa960;
const HANGUL_L_EXTENDED_END = 0xa97c;
const HANGUL_V_EXTENDED_START = 0xd7b0;
const HANGUL_V_EXTENDED_END = 0xd7c6;
const HANGUL_T_EXTENDED_START = 0xd7cb;
const HANGUL_T_EXTENDED_END = 0xd7fb;
const HANGUL_SYLLABLE_START = 0xac00;
const HANGUL_SYLLABLE_END = 0xd7a3;
const HANGUL_T_COUNT = 28;
const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;

function foldSigma(value: string): string {
  let folded = '';
  for (let index = 0; index < value.length; index += 1) {
    const char = value.charAt(index);
    folded += char === FINAL_SIGMA ? SIGMA : char;
  }
  return folded;
}

export function normalizeTextValue(value: string): string {
  return foldSigma(value.normalize('NFKC').toLowerCase());
}

export function normalizeQueryValue(query: string): string {
  return normalizeTextValue(query).replace(/\s+/g, ' ').trim();
}

export function createNormalizeBudget(maxChars: number): NormalizeBudget {
  return {
    remaining: Number.isFinite(maxChars)
      ? Math.max(0, Math.floor(maxChars))
      : Number.POSITIVE_INFINITY,
    truncated: false,
  };
}

export function isHighSurrogate(code: number): boolean {
  return code >= HIGH_SURROGATE_START && code <= HIGH_SURROGATE_END;
}

function isLowSurrogate(code: number): boolean {
  return code >= LOW_SURROGATE_START && code <= LOW_SURROGATE_END;
}

function safeCutLength(value: string, maxLength: number): number {
  let length = Math.min(maxLength, value.length);
  if (
    length > 0 &&
    length < value.length &&
    isHighSurrogate(value.charCodeAt(length - 1)) &&
    isLowSurrogate(value.charCodeAt(length))
  ) {
    length -= 1;
  }
  return length;
}

function isHangulL(code: number): boolean {
  return (
    (code >= HANGUL_L_START && code <= HANGUL_L_END) ||
    (code >= HANGUL_L_EXTENDED_START && code <= HANGUL_L_EXTENDED_END)
  );
}

function isHangulV(code: number): boolean {
  return (
    (code >= HANGUL_V_START && code <= HANGUL_V_END) ||
    (code >= HANGUL_V_EXTENDED_START && code <= HANGUL_V_EXTENDED_END)
  );
}

function isHangulT(code: number): boolean {
  return (
    (code >= HANGUL_T_START && code <= HANGUL_T_END) ||
    (code >= HANGUL_T_EXTENDED_START && code <= HANGUL_T_EXTENDED_END)
  );
}

function isHangulLvSyllable(code: number): boolean {
  return (
    code >= HANGUL_SYLLABLE_START &&
    code <= HANGUL_SYLLABLE_END &&
    (code - HANGUL_SYLLABLE_START) % HANGUL_T_COUNT === 0
  );
}

function joinsCluster(lastCode: number, codePoint: number, char: string): boolean {
  if (COMBINING_MARK.test(char)) return true;
  if (isHangulL(lastCode) && isHangulV(codePoint)) return true;
  if (isHangulV(lastCode) && isHangulT(codePoint)) return true;
  return isHangulLvSyllable(lastCode) && isHangulT(codePoint);
}

function spaceToken(): NormalizedToken {
  return { char: ' ', refs: undefined };
}

function flushCluster(cluster: Cluster, tokens: NormalizedToken[], budget: NormalizeBudget): void {
  if (cluster.text.length === 0) return;
  const normalized = foldSigma(cluster.text.normalize('NFKC').toLowerCase());
  if (normalized.length === 0) return;
  const available = budget.remaining;
  const length = safeCutLength(normalized, available);
  if (length < normalized.length) budget.truncated = true;
  for (let index = 0; index < length; index += 1) {
    const char = normalized.charAt(index);
    if (WHITESPACE.test(char)) {
      tokens.push(spaceToken());
    } else {
      tokens.push({ char, refs: cluster.refs });
    }
    budget.remaining -= 1;
  }
}

export function normalizeLineGlyphs(
  glyphs: readonly NormalizedGlyph[],
  budget: NormalizeBudget = createNormalizeBudget(Number.POSITIVE_INFINITY),
): NormalizedToken[] {
  const tokens: NormalizedToken[] = [];
  let cluster: Cluster | undefined;
  const flush = (): void => {
    if (cluster === undefined) return;
    flushCluster(cluster, tokens, budget);
    cluster = undefined;
  };
  const pushSpace = (): boolean => {
    flush();
    if (budget.remaining <= 0) {
      budget.truncated = true;
      return false;
    }
    tokens.push(spaceToken());
    budget.remaining -= 1;
    return true;
  };
  for (const glyph of glyphs) {
    if (budget.truncated) break;
    if (glyph.spaceBefore && !pushSpace()) break;
    const text = glyph.text;
    let offset = 0;
    while (offset < text.length) {
      if (budget.truncated) break;
      const codePoint = text.codePointAt(offset);
      if (codePoint === undefined) break;
      const char = String.fromCodePoint(codePoint);
      if (WHITESPACE.test(char)) {
        if (!pushSpace()) break;
        offset += char.length;
        continue;
      }
      const ref = { glyphIndex: glyph.glyphIndex, offset };
      const joiningCode = COMPATIBILITY_JAMO.test(char)
        ? (char.normalize('NFKC').codePointAt(0) ?? codePoint)
        : codePoint;
      if (
        cluster !== undefined &&
        cluster.text.length < MAX_CLUSTER_LENGTH &&
        joinsCluster(cluster.lastCode, joiningCode, char)
      ) {
        cluster.text += char;
        cluster.refs.push(ref);
        if (!COMBINING_MARK.test(char)) cluster.lastCode = joiningCode;
      } else {
        flush();
        if (budget.truncated) break;
        cluster = { text: char, refs: [ref], lastCode: joiningCode };
      }
      offset += char.length;
    }
  }
  if (!budget.truncated) flush();
  return tokens;
}
