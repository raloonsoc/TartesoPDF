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
};

export type PageText = {
  readonly glyphs: readonly PageTextGlyph[];
  readonly completion: PageCompletion;
};

const MAX_TEXT_GLYPHS = 1_000_000;

export function readPageText(
  document: CosDocument,
  page: Page,
  fonts: FontCache,
  budget = new PageBudget(),
): PageText {
  const glyphs: PageTextGlyph[] = [];
  const target: DrawTarget = {
    fillPath() {},
    strokePath() {},
    showGlyphs(run) {
      collectRun(run, glyphs);
    },
    drawImage() {},
  };
  const options = { drawImages: false, budget, maxGlyphs: MAX_TEXT_GLYPHS };
  const { completion } = interpretPage(document, page, IDENTITY, target, fonts, options);
  return { glyphs, completion };
}

function collectRun(run: GlyphRun, glyphs: PageTextGlyph[]): void {
  const { font, codes, codeLengths, offsets, yOffsets, fontSize, horizontalScale, rise } = run;
  const { textMatrix, matrix } = run;
  for (let index = 0; index < codes.length; index++) {
    const code = codes[index];
    if (code === undefined) continue;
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
    });
  }
}
