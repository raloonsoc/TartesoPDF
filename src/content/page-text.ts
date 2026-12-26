import type { CosDocument } from '../cos/document.ts';
import type { Page } from '../cos/page-tree.ts';
import type { DrawTarget, GlyphRun } from './draw-target.ts';
import { interpretPage } from './interpreter.ts';
import { IDENTITY, type Matrix, multiply } from './matrix.ts';
import { FontCache, createFontCache } from './simple-font.ts';

export type PageTextGlyph = {
  readonly text: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly width: number;
};

export function readPageText(
  document: CosDocument,
  page: Page,
  initialMatrix?: Matrix,
  fonts?: FontCache,
): PageTextGlyph[];
export function readPageText(document: CosDocument, page: Page, fonts: FontCache): PageTextGlyph[];
export function readPageText(
  document: CosDocument,
  page: Page,
  matrixOrFonts: Matrix | FontCache = IDENTITY,
  fonts?: FontCache,
): PageTextGlyph[] {
  const isFonts = matrixOrFonts instanceof FontCache;
  const initialMatrix = isFonts ? IDENTITY : matrixOrFonts;
  const cache = isFonts ? matrixOrFonts : (fonts ?? createFontCache(document));
  const glyphs: PageTextGlyph[] = [];
  const target: DrawTarget = {
    fillPath() {},
    strokePath() {},
    showGlyphs(run) {
      collectRun(run, glyphs);
    },
  };
  interpretPage(document, page, initialMatrix, target, cache);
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
