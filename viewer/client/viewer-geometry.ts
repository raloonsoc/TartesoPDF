import { PAGE_TOP_MARGIN, type PageLayout, type StripLayout } from './layout.ts';
import type { PageGeometry } from './page-geometry.ts';
import { displayPointToPage, pagePointToDisplay } from './page-geometry.ts';
import type { PagePoint } from './viewer-types.ts';

export type ZoomAnchor = {
  readonly page: number;
  readonly fractionX: number;
  readonly fractionY: number;
  readonly offsetX: number;
  readonly offsetY: number;
};

function firstPageEndingAt(layout: StripLayout, y: number): PageLayout | undefined {
  const pages = layout.pages;
  let low = 0;
  let high = pages.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const page = pages[middle];
    if (page === undefined) break;
    if (page.top + page.height < y) low = middle + 1;
    else high = middle;
  }
  return pages[low];
}

export function findPageAtContent(
  layout: StripLayout,
  x: number,
  y: number,
): PageLayout | undefined {
  const candidate = firstPageEndingAt(layout, y);
  if (candidate === undefined) return undefined;
  if (y < candidate.top || y > candidate.top + candidate.height) return undefined;
  if (x < candidate.left || x > candidate.left + candidate.width) return undefined;
  return candidate;
}

export function captureAnchor(
  stage: ViewerElement,
  layout: StripLayout,
  clientX: number,
  clientY: number,
): ZoomAnchor | undefined {
  const rect = stage.getBoundingClientRect();
  const contentX = stage.scrollLeft + (clientX - rect.left);
  const contentY = stage.scrollTop + (clientY - rect.top);
  const page = firstPageEndingAt(layout, contentY);
  if (page === undefined) return undefined;
  const gapAbove = Math.max(0, page.top - contentY);
  return {
    page: page.index,
    fractionX: (contentX - page.left) / page.width,
    fractionY: (contentY + gapAbove - page.top) / page.height,
    offsetX: clientX - rect.left,
    offsetY: clientY - rect.top + gapAbove,
  };
}

export function restoreAnchor(
  stage: ViewerElement,
  layout: StripLayout,
  anchor: ZoomAnchor | undefined,
): void {
  if (anchor === undefined) return;
  const page = layout.pages[anchor.page];
  if (page === undefined) return;
  stage.scrollLeft = page.left + page.width * anchor.fractionX - anchor.offsetX;
  stage.scrollTop = page.top + page.height * anchor.fractionY - anchor.offsetY;
}

export function centerPoint(stage: ViewerElement): {
  readonly clientX: number;
  readonly clientY: number;
} {
  const rect = stage.getBoundingClientRect();
  return {
    clientX: rect.left + stage.clientWidth / 2,
    clientY: rect.top + stage.clientHeight / 2,
  };
}

export function readingStartPoint(stage: ViewerElement): {
  readonly clientX: number;
  readonly clientY: number;
} {
  const { top } = stage.getBoundingClientRect();
  return { clientX: centerPoint(stage).clientX, clientY: top + PAGE_TOP_MARGIN };
}

export function pagePointToCss(
  layoutPage: PageLayout,
  geometry: PageGeometry,
  xPoints: number,
  yPoints: number,
): { readonly x: number; readonly y: number } {
  const display = pagePointToDisplay(geometry, xPoints, yPoints);
  return {
    x: display.x * layoutPage.width,
    y: display.y * layoutPage.height,
  };
}

export function clientPointToPagePoint(
  stage: ViewerElement,
  layout: StripLayout,
  clientX: number,
  clientY: number,
  geometryFor: (page: number) => PageGeometry,
): PagePoint | undefined {
  const rect = stage.getBoundingClientRect();
  const contentX = stage.scrollLeft + (clientX - rect.left);
  const contentY = stage.scrollTop + (clientY - rect.top);
  const page = findPageAtContent(layout, contentX, contentY);
  if (page === undefined) return undefined;
  const point = displayPointToPage(
    geometryFor(page.index),
    (contentX - page.left) / page.width,
    (contentY - page.top) / page.height,
  );
  return { page: page.index, xPoints: point.x, yPoints: point.y };
}
