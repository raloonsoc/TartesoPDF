import type { CosDocument } from '../cos/document.ts';
import type { Page } from '../cos/page-tree.ts';
import { type FontCache, createFontCache } from '../content/simple-font.ts';
import { interpretPage } from '../content/interpreter.ts';
import { createSurface, type Surface } from '../raster/surface.ts';
import { computePageGeometry } from './page-geometry.ts';
import { createRasterTarget } from './raster-target.ts';

export type RenderPageResult = {
  readonly surface: Surface;
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly problems: readonly string[];
  readonly problemCount: number;
};

const WHITE = { red: 255, green: 255, blue: 255 };

export function renderPage(
  document: CosDocument,
  page: Page,
  longSidePixels: number,
  fonts: FontCache = createFontCache(document),
): RenderPageResult {
  const geometry = computePageGeometry(page.cropBox, page.rotation, page.userUnit, longSidePixels);
  const surface = createSurface(geometry.widthPixels, geometry.heightPixels, WHITE);
  const report = interpretPage(document, page, geometry.matrix, createRasterTarget(surface), fonts);
  return {
    surface,
    widthPoints: geometry.widthPoints,
    heightPoints: geometry.heightPoints,
    problems: report.problems,
    problemCount: report.problemCount,
  };
}
