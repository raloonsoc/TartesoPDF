import type { FontCache } from '../content/font-cache.ts';
import { interpretPage, type PageCompletion } from '../content/interpreter.ts';
import { PageBudget, type PageLimits } from '../cos/budget.ts';
import type { CosDocument } from '../cos/document.ts';
import type { Page } from '../cos/page-tree.ts';
import { compositeOverPaper } from '../raster/composite.ts';
import { type Color, createTransparentSurface, type Surface } from '../raster/surface.ts';
import { computePageGeometry } from './page-geometry.ts';
import { createRasterTarget } from './raster-target.ts';

export type RenderPageResult = {
  readonly surface: Surface;
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly problems: readonly string[];
  readonly problemCount: number;
  readonly completion: PageCompletion;
};

const WHITE: Color = { red: 255, green: 255, blue: 255 };

export function renderPage(
  document: CosDocument,
  page: Page,
  longSidePixels: number,
  fonts: FontCache,
  limits?: PageLimits,
): RenderPageResult {
  const geometry = computePageGeometry(page.cropBox, page.rotation, page.userUnit, longSidePixels);
  const surface = createTransparentSurface(geometry.widthPixels, geometry.heightPixels);
  const budget = new PageBudget(limits);
  const degradations: string[] = [];
  const target = createRasterTarget(surface, budget.chargeWork, (message) => {
    degradations.push(message);
  });
  const report = interpretPage(document, page, geometry.matrix, target, fonts, { budget });
  compositeOverPaper(surface, WHITE);
  return {
    surface,
    widthPoints: geometry.widthPoints,
    heightPoints: geometry.heightPoints,
    problems: [...report.problems, ...degradations],
    problemCount: report.problemCount + degradations.length,
    completion: report.completion,
  };
}
