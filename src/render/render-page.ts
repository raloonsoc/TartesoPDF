import type { FontCache } from '../content/font-cache.ts';
import { takeCurveDegradation } from '../raster/flatten.ts';
import { interpretPage, type PageCompletion } from '../content/interpreter.ts';
import type { PageBudget } from '../cos/budget.ts';
import type { CosDocument } from '../cos/document.ts';
import type { Rectangle, Rotation } from '../cos/page-attributes.ts';
import type { Page } from '../cos/page-tree.ts';
import { compositeOverPaper } from '../raster/paper.ts';
import {
  type Color,
  createTransparentSurface,
  type Stripes,
  type Surface,
} from '../raster/surface.ts';
import { computePageGeometry } from './page-geometry.ts';
import { createRasterTarget } from './raster-target.ts';

export type RenderPageResult = {
  readonly surface: Surface;
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly cropBox: Rectangle;
  readonly rotation: Rotation;
  readonly userUnit: number;
  readonly problems: readonly string[];
  readonly problemCount: number;
  readonly completion: PageCompletion;
  readonly workers: number;
};

export type PageShare = {
  readonly stripes?: Stripes;
  readonly onPaintFailure: () => void;
};

const WHITE: Color = { red: 255, green: 255, blue: 255 };
const CHORDED_CURVES =
  'El trazado aplanado supera su tope de segmentos; parte de las curvas se dibuja con cuerdas';

export function renderPage(
  document: CosDocument,
  page: Page,
  longSidePixels: number,
  fonts: FontCache,
  budget: PageBudget,
  share?: PageShare,
): RenderPageResult {
  const geometry = computePageGeometry(page.cropBox, page.rotation, page.userUnit, longSidePixels);
  const whole = createTransparentSurface(geometry.widthPixels, geometry.heightPixels);
  const surface = share?.stripes === undefined ? whole : { ...whole, stripes: share.stripes };
  const degradations: string[] = [];
  const target = createRasterTarget(
    surface,
    budget.chargeWork,
    (message) => {
      degradations.push(message);
    },
    undefined,
    share?.onPaintFailure,
  );
  takeCurveDegradation();
  const report = interpretPage(document, page, geometry.matrix, target, fonts, { budget });
  if (takeCurveDegradation()) degradations.push(CHORDED_CURVES);
  const drawn = target.finish();
  compositeOverPaper(drawn, WHITE);
  return {
    surface: drawn,
    widthPoints: geometry.widthPoints,
    heightPoints: geometry.heightPoints,
    cropBox: geometry.cropBox,
    rotation: geometry.rotation,
    userUnit: geometry.userUnit,
    problems: [...report.problems, ...degradations],
    problemCount: report.problemCount + degradations.length,
    completion: report.completion,
    workers: 0,
  };
}
