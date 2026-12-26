import type { CosDocument } from '../cos/document.ts';
import type { Page } from '../cos/page-tree.ts';
import type { DrawTarget, GlyphRun } from './draw-target.ts';
import { interpretPage } from './interpreter.ts';
import { IDENTITY, type Matrix, multiply } from './matrix.ts';
import type { FontCache } from './font-cache.ts';

export type PageTextGlyph = {
  readonly text: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly width: number;
};

export function readPageText(document: CosDocument, page: Page, fonts: FontCache): PageTextGlyph[] {
  const glyphs: PageTextGlyph[] = [];
  const target: DrawTarget = {
    fillPath() {},
    strokePath() {},
    showGlyphs(run) {
      collectRun(run, glyphs);
    },
  };
  interpretPage(document, page, IDENTITY, target, fonts);
  return glyphs;
}

function collectRun(run: GlyphRun, glyphs: PageTextGlyph[]): void {
  const { font, codes, offsets, fontSize, horizontalScale, rise, textMatrix, matrix } = run;
  for (let index = 0; index < codes.length; index++) {
    const code = codes[index];
    if (code === undefined) continue;
    const offset = offsets[index] ?? 0;
    const local: Matrix = {
      a: fontSize * horizontalScale,
      b: 0,
      c: 0,
      d: fontSize,
      e: offset,
      f: rise,
    };
    const glyphMatrix = multiply(local, textMatrix);
    const total = multiply(glyphMatrix, matrix);
    const advance = font.advance(code);
    glyphs.push({
      text: font.unicode(code),
      x: total.e,
      y: total.f,
      width: Math.hypot(total.a * advance, total.b * advance),
    });
  }
}
