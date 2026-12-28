export type PageSize = {
  readonly widthPoints: number;
  readonly heightPoints: number;
};

export type PageLayout = PageSize & {
  readonly index: number;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
};

export type StripLayout = {
  readonly zoom: number;
  readonly pages: readonly PageLayout[];
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly padding: number;
  readonly gap: number;
};

export type FitMode = 'width' | 'page' | 'none';

export type Viewport = {
  readonly width: number;
  readonly height: number;
};

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
export const DEFAULT_ZOOM = 1;
export const CSS_PX_PER_POINT = 96 / 72;
export const PAGE_GAP = 24;
export const STAGE_PADDING = 24;
export const PAGE_TOP_MARGIN = 16;
const SCROLL_ROUNDING = 1;

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

export function pageDisplaySize(
  size: PageSize,
  zoom: number,
): { readonly width: number; readonly height: number } {
  return {
    width: Math.max(1, size.widthPoints * CSS_PX_PER_POINT * zoom),
    height: Math.max(1, size.heightPoints * CSS_PX_PER_POINT * zoom),
  };
}

export function fitWidthZoom(
  viewportWidth: number,
  pageWidthPoints: number,
  horizontalPadding = STAGE_PADDING * 2,
): number {
  const available = Math.max(64, viewportWidth - horizontalPadding);
  const baseWidth = Math.max(1, pageWidthPoints * CSS_PX_PER_POINT);
  return clampZoom(available / baseWidth);
}

export function fitPageZoom(
  viewportWidth: number,
  viewportHeight: number,
  size: PageSize,
  padding = STAGE_PADDING * 2,
): number {
  const availableWidth = Math.max(64, viewportWidth - padding);
  const availableHeight = Math.max(64, viewportHeight - padding);
  const baseWidth = Math.max(1, size.widthPoints * CSS_PX_PER_POINT);
  const baseHeight = Math.max(1, size.heightPoints * CSS_PX_PER_POINT);
  return clampZoom(Math.min(availableWidth / baseWidth, availableHeight / baseHeight));
}

export function fitZoom(
  mode: FitMode,
  viewport: Viewport,
  size: PageSize,
  currentZoom: number,
): number {
  if (mode === 'width') return fitWidthZoom(viewport.width, size.widthPoints);
  if (mode === 'page') return fitPageZoom(viewport.width, viewport.height, size);
  return currentZoom;
}

export function buildStripLayout(
  sizes: readonly PageSize[],
  zoom: number,
  viewportWidth: number,
  viewportHeight = 0,
): StripLayout {
  const clampedZoom = clampZoom(zoom);
  let widest = 0;
  let lastHeight = 0;
  let totalHeight = STAGE_PADDING * 2;
  for (const size of sizes) {
    const display = pageDisplaySize(size, clampedZoom);
    if (display.width > widest) widest = display.width;
    lastHeight = display.height;
    totalHeight += display.height + PAGE_GAP;
  }
  if (sizes.length > 0) totalHeight -= PAGE_GAP;
  const viewport = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const trailingSpace =
    sizes.length === 0 ? viewport : Math.max(0, viewport - lastHeight - STAGE_PADDING);
  const contentWidth = Math.max(viewportWidth, widest + STAGE_PADDING * 2);
  const pages: PageLayout[] = [];
  let top = STAGE_PADDING;
  for (let index = 0; index < sizes.length; index += 1) {
    const size = sizes[index];
    if (size === undefined) continue;
    const display = pageDisplaySize(size, clampedZoom);
    pages.push({
      index,
      top,
      left: (contentWidth - display.width) / 2,
      width: display.width,
      height: display.height,
      widthPoints: size.widthPoints,
      heightPoints: size.heightPoints,
    });
    top += display.height + PAGE_GAP;
  }
  return {
    zoom: clampedZoom,
    pages,
    contentWidth,
    contentHeight: totalHeight + trailingSpace,
    padding: STAGE_PADDING,
    gap: PAGE_GAP,
  };
}

export function visiblePageRange(
  layout: StripLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = 0,
): readonly number[] {
  const pages = layout.pages;
  if (pages.length === 0) return [];
  const topEdge = scrollTop - overscan;
  const bottomEdge = scrollTop + viewportHeight + overscan;
  let low = 0;
  let high = pages.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const page = pages[middle];
    if (page === undefined) break;
    if (page.top + page.height < topEdge) low = middle + 1;
    else high = middle;
  }
  const visible: number[] = [];
  for (let index = low; index < pages.length; index += 1) {
    const page = pages[index];
    if (page === undefined) break;
    if (page.top > bottomEdge) break;
    if (page.top + page.height >= topEdge) visible.push(index);
  }
  return visible;
}

export function pageTop(layout: StripLayout, pageIndex: number): number {
  const page = layout.pages[pageIndex];
  if (page === undefined) return layout.padding;
  return page.top;
}

export function currentPageForScroll(
  layout: StripLayout,
  scrollTop: number,
  topMargin = PAGE_TOP_MARGIN,
): number {
  const pages = layout.pages;
  if (pages.length === 0) return 0;
  const anchor = scrollTop + topMargin + SCROLL_ROUNDING;
  let low = 0;
  let high = pages.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const page = pages[middle];
    if (page === undefined) break;
    if (page.top <= anchor) low = middle + 1;
    else high = middle;
  }
  return Math.min(pages.length - 1, Math.max(0, low - 1));
}
