import type { ChargeWork } from './charge-work.ts';
import { type Bitmap, combineBitmap, createBitmap, fillSpan } from './bitmap.ts';
import { ImageError } from './image-error.ts';
import { MAX_IMAGE_PIXELS, MAX_JBIG2_SEGMENTS } from './image-limits.ts';
import {
  bitmapBytes,
  type Budget,
  createBudget,
  RETAINED_RESULT_BYTES,
  spendMemory,
  spendRows,
  spendWork,
} from './jbig2-budget.ts';
import { type HuffmanTable, readHuffmanTableSegment } from './jbig2-huffman.ts';
import {
  decodeGenericSegment,
  decodeHalftoneSegment,
  decodePatternSegment,
  decodeRefinementSegment,
  readRegionInfo,
  type RegionInfo,
} from './jbig2-region-segments.ts';
import { createByteCursor, readSegment, type Segment } from './jbig2-segments.ts';
import {
  decodeSymbolSegment,
  decodeTextSegment,
  type Dictionary,
} from './jbig2-symbol-segments.ts';

export type Jbig2Image = {
  readonly bitmap: Bitmap;
  readonly problem: string | undefined;
};

type Result =
  | { readonly kind: 'symbols'; readonly dictionary: Dictionary }
  | { readonly kind: 'patterns'; readonly patterns: readonly Bitmap[] }
  | { readonly kind: 'table'; readonly table: HuffmanTable }
  | { readonly kind: 'region'; readonly bitmap: Bitmap };

type Page = {
  readonly bitmap: Bitmap;
  readonly results: Map<number, Result>;
  readonly budget: Budget;
  readonly problems: string[];
  segments: number;
};

const SEGMENT_COST = 256;

const SYMBOL_DICTIONARY = 0;
const PATTERN_DICTIONARY = 16;
const PAGE_INFORMATION = 48;
const END_OF_PAGE = 49;
const END_OF_FILE = 51;
const TABLES = 53;
const TEXT_REGIONS = new Set([4, 6, 7]);
const HALFTONE_REGIONS = new Set([20, 22, 23]);
const GENERIC_REGIONS = new Set([36, 38, 39]);
const REFINEMENT_REGIONS = new Set([40, 42, 43]);
const INTERMEDIATE_REGIONS = new Set([4, 20, 36, 40]);
const PAGE_DEFAULT_PIXEL = 4;
const PAGE_FLAGS_OFFSET = 16;

export function decodeJbig2(
  data: Uint8Array,
  globals: Uint8Array | undefined,
  width: number,
  height: number,
  chargeWork?: ChargeWork,
): Jbig2Image {
  const page: Page = {
    bitmap: createBitmap(width, height, 0, MAX_IMAGE_PIXELS),
    results: new Map(),
    budget: createBudget(chargeWork),
    problems: [],
    segments: 0,
  };
  if (globals !== undefined) decodeStream(page, globals);
  decodeStream(page, data);
  return { bitmap: page.bitmap, problem: page.problems[0] };
}

function decodeStream(page: Page, data: Uint8Array): void {
  let position = 0;
  while (position < data.length) {
    page.segments += 1;
    if (page.segments > MAX_JBIG2_SEGMENTS) {
      page.problems.push('JBIG2: demasiados segmentos');
      return;
    }
    let next: ReturnType<typeof readSegment>;
    try {
      next = readSegment(data.subarray(position));
    } catch (error) {
      if (!(error instanceof ImageError)) throw error;
      page.problems.push(error.message);
      return;
    }
    const { segment, size } = next;
    if (segment.type === END_OF_PAGE || segment.type === END_OF_FILE) return;
    decodeSafely(page, segment);
    position += size;
  }
}

function decodeSafely(page: Page, segment: Segment): void {
  if (segment.truncated) page.problems.push(`JBIG2: segmento ${segment.number} truncado`);
  try {
    spendWork(page.budget, SEGMENT_COST);
    decodeSegment(page, segment);
  } catch (error) {
    if (!(error instanceof ImageError)) throw error;
    page.problems.push(`JBIG2: segmento ${segment.number}: ${error.message}`);
  }
}

function decodeSegment(page: Page, segment: Segment): void {
  const { type, data, number } = segment;
  const { budget } = page;
  if (type === PAGE_INFORMATION) {
    if (((data[PAGE_FLAGS_OFFSET] ?? 0) & PAGE_DEFAULT_PIXEL) !== 0) {
      spendRows(budget, page.bitmap.height, page.bitmap.width);
      blacken(page.bitmap);
    }
    return;
  }
  if (type === TABLES) {
    keep(page, number, { kind: 'table', table: readHuffmanTableSegment(data, budget) });
  } else if (type === SYMBOL_DICTIONARY) {
    const { dictionaries, tables } = referred(page, segment);
    const dictionary = decodeSymbolSegment(data, dictionaries, tables, budget);
    keep(page, number, { kind: 'symbols', dictionary });
  } else if (type === PATTERN_DICTIONARY) {
    keep(page, number, { kind: 'patterns', patterns: decodePatternSegment(data, budget) });
  } else if (TEXT_REGIONS.has(type)) {
    const { dictionaries, tables } = referred(page, segment);
    const { info, bitmap } = decodeTextSegment(data, dictionaries, tables, budget);
    place(page, segment, info, bitmap);
  } else if (
    HALFTONE_REGIONS.has(type) ||
    GENERIC_REGIONS.has(type) ||
    REFINEMENT_REGIONS.has(type)
  ) {
    decodeRegion(page, segment);
  }
}

function keep(page: Page, number: number, result: Result): void {
  spendMemory(page.budget, RETAINED_RESULT_BYTES);
  page.results.set(number, result);
}

function blacken({ data, width, height, stride }: Bitmap): void {
  for (let y = 0; y < height; y++) fillSpan(data, y * stride, 0, width);
}

function decodeRegion(page: Page, segment: Segment): void {
  const { type, data } = segment;
  const cursor = createByteCursor(data);
  const info = readRegionInfo(cursor);
  if (HALFTONE_REGIONS.has(type)) {
    const { patterns } = referred(page, segment);
    place(page, segment, info, decodeHalftoneSegment(cursor, info, patterns, page.budget));
  } else if (GENERIC_REGIONS.has(type)) {
    place(page, segment, info, decodeGenericSegment(cursor, info, segment, page.budget));
  } else {
    const reference = referenceBitmap(page, segment, info);
    place(page, segment, info, decodeRefinementSegment(cursor, info, reference, page.budget));
  }
}

function referred(page: Page, segment: Segment) {
  const dictionaries: Dictionary[] = [];
  const tables: HuffmanTable[] = [];
  let patterns: readonly Bitmap[] | undefined;
  spendWork(page.budget, segment.references.length);
  for (const number of segment.references) {
    const result = page.results.get(number);
    if (result === undefined) {
      throw new ImageError(`JBIG2: falta el segmento ${number} al que remite`);
    }
    if (result.kind === 'symbols') dictionaries.push(result.dictionary);
    if (result.kind === 'table') tables.push(result.table);
    if (result.kind === 'patterns') patterns ??= result.patterns;
  }
  return { dictionaries, tables, patterns: patterns ?? [] };
}

function referenceBitmap(page: Page, segment: Segment, info: RegionInfo): Bitmap {
  const [number] = segment.references;
  if (number === undefined) {
    spendRows(page.budget, info.height, info.width);
    const copy = createBitmap(info.width, info.height);
    combineBitmap(copy, page.bitmap, -info.x, -info.y, 'replace');
    return copy;
  }
  const result = page.results.get(number);
  if (result?.kind !== 'region') {
    throw new ImageError(`JBIG2: falta la región ${number} que se quiere refinar`);
  }
  page.results.delete(number);
  return result.bitmap;
}

function place(page: Page, segment: Segment, info: RegionInfo, bitmap: Bitmap): void {
  if (INTERMEDIATE_REGIONS.has(segment.type)) {
    spendMemory(page.budget, bitmapBytes(bitmap.width, bitmap.height));
    keep(page, segment.number, { kind: 'region', bitmap });
    return;
  }
  combineBitmap(page.bitmap, bitmap, info.x, info.y, info.operator);
}
