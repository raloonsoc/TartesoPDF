export const THUMBNAIL_WIDTH = 112;
export const THUMBNAIL_HEIGHT = 158;
const COLUMNS = 2;
const COLUMN_GAP = 16;
const LABEL_HEIGHT = 24;
const ROW_GAP = 16;
const ROW_HEIGHT = THUMBNAIL_HEIGHT + LABEL_HEIGHT + ROW_GAP;
const PADDING_TOP = 20;
const PADDING_BOTTOM = 16;
const OVERSCAN_ROWS = 1;

export type ThumbnailRange = {
  readonly start: number;
  readonly end: number;
};

export function thumbnailPosition(page: number): { readonly left: number; readonly top: number } {
  return {
    left: (page % COLUMNS) * (THUMBNAIL_WIDTH + COLUMN_GAP),
    top: PADDING_TOP + Math.floor(page / COLUMNS) * ROW_HEIGHT,
  };
}

export function thumbnailGridHeight(pageCount: number): number {
  return PADDING_TOP + Math.ceil(pageCount / COLUMNS) * ROW_HEIGHT + PADDING_BOTTOM;
}

export function visibleThumbnails(
  scrollTop: number,
  viewportHeight: number,
  pageCount: number,
): ThumbnailRange {
  const firstRow = Math.floor((scrollTop - PADDING_TOP) / ROW_HEIGHT) - OVERSCAN_ROWS;
  const lastRow =
    Math.ceil((scrollTop + viewportHeight - PADDING_TOP) / ROW_HEIGHT) + OVERSCAN_ROWS;
  const end = Math.min(pageCount, Math.max(0, lastRow * COLUMNS));
  return { start: Math.min(end, Math.max(0, firstRow * COLUMNS)), end };
}

export function scrollToShowThumbnail(
  page: number,
  scrollTop: number,
  viewportHeight: number,
): number {
  const { top } = thumbnailPosition(page);
  const isVisible = top >= scrollTop && top + ROW_HEIGHT <= scrollTop + viewportHeight;
  return isVisible ? scrollTop : Math.max(0, top - PADDING_TOP);
}
