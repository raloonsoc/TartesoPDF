import { PageBudget } from '../cos/budget.ts';
import type { CosDocument } from '../cos/document.ts';
import type { Page } from '../cos/page-tree.ts';
import type { DrawTarget, GlyphRun } from './draw-target.ts';
import { interpretPage, type PageCompletion } from './interpreter.ts';
import { IDENTITY, type Matrix, multiply } from './matrix.ts';
import type { FontCache } from './font-cache.ts';

export type PageTextGlyph = {
  readonly text: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
};

export type PageText = {
  readonly glyphs: readonly PageTextGlyph[];
  readonly completion: PageCompletion;
  readonly truncated: boolean;
};

const FULL_TURN = 360;

type GlyphCollection = {
  readonly glyphs: PageTextGlyph[];
  readonly limit: number;
  truncated: boolean;
};

const MAX_TEXT_GLYPHS = 1_000_000;

export function readPageText(
  document: CosDocument,
  page: Page,
  fonts: FontCache,
  budget = new PageBudget(),
  maxGlyphs = MAX_TEXT_GLYPHS,
): PageText {
  const collection: GlyphCollection = {
    glyphs: [],
    limit: Math.max(0, Math.floor(maxGlyphs)),
    truncated: false,
  };
  const target: DrawTarget = {
    fillPath() {},
    strokePath() {},
    showGlyphs(run) {
      collectRun(run, collection);
    },
    drawImage() {},
  };
  const options = {
    drawImages: false,
    budget,
    maxGlyphs: MAX_TEXT_GLYPHS,
    shouldStop: () => collection.truncated,
  };
  const { completion } = interpretPage(document, page, IDENTITY, target, fonts, options);
  return { glyphs: collection.glyphs, completion, truncated: collection.truncated };
}

function textAngle(matrix: Matrix): number {
  const degrees = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
  const normalized = ((degrees % FULL_TURN) + FULL_TURN) % FULL_TURN;
  if (normalized === 0 || Math.abs(normalized - FULL_TURN) < 1e-9) return 0;
  return normalized;
}

function collectRun(run: GlyphRun, collection: GlyphCollection): void {
  if (collection.truncated) return;
  const glyphs = collection.glyphs;
  const { font, codes, codeLengths, offsets, yOffsets, fontSize, horizontalScale, rise } = run;
  const { textMatrix, matrix } = run;
  for (let index = 0; index < codes.length; index++) {
    const code = codes[index];
    if (code === undefined) continue;
    if (glyphs.length >= collection.limit) {
      collection.truncated = true;
      return;
    }
    const length = codeLengths[index] ?? 1;
    const offset = offsets[index] ?? 0;
    const yOffset = yOffsets[index] ?? 0;
    const local: Matrix = {
      a: fontSize * horizontalScale,
      b: 0,
      c: 0,
      d: fontSize,
      e: offset,
      f: rise + yOffset,
    };
    const glyphMatrix = multiply(local, textMatrix);
    const total = multiply(glyphMatrix, matrix);
    const advance = font.advance(code, length);
    glyphs.push({
      text: font.unicode(code, length),
      x: total.e,
      y: total.f,
      width: Math.hypot(total.a * advance, total.b * advance),
      height: Math.hypot(total.c, total.d),
      angle: textAngle(total),
    });
  }
}
