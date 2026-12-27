export const PAGE_BYTES = 65536;
export const MAX_KERNEL_PAGES = 32768;
export const MAX_CROSSING_PAIRS = 2048;

export const ARRAY_NAMES = [
  'x0',
  'y0',
  'x1',
  'y1',
  'direction',
  'rowArea',
  'rowCover',
  'splitYs',
  'rowHead',
  'nextEdge',
  'endRow',
  'rowPos',
  'activeEdges',
  'rowEdges',
  'sweepActive',
  'bandEdges',
  'keys',
  'xTop',
  'xBottom',
  'eventY',
  'eventEdge',
  'eventKind',
] as const;

export type ArrayName = (typeof ARRAY_NAMES)[number];
