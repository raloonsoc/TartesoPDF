import type { CosDocument } from '../cos/document.ts';
import type { PdfArray, PdfDictionary, PdfObject } from '../cos/objects.ts';
import { FontError } from '../fonts/font-error.ts';
import { buildRangeIndex, lookupRangeIndex } from '../fonts/range-index.ts';

const WIDTH_UNITS = 1000;
const MAX_CID = 65_535;
const DEFAULT_HORIZONTAL_WIDTH = 1000;
const DEFAULT_VERTICAL_ORIGIN_Y = 880;
const DEFAULT_VERTICAL_DISPLACEMENT = -1000;
const MAX_METRIC_STEPS = 1_000_000;

export type VerticalMetricsOut = {
  displacement: number;
  originX: number;
  originY: number;
};

export type CidMetrics = {
  horizontalWidth(cid: number): number;
  declaresWidth(cid: number): boolean;
  verticalMetrics(cid: number, out: VerticalMetricsOut): void;
};

type WidthSingle = {
  readonly width: number;
  readonly order: number;
};

type WidthRange = {
  readonly start: number;
  readonly end: number;
  readonly width: number;
  readonly order: number;
};

type VerticalSingle = {
  readonly displacement: number;
  readonly originX: number;
  readonly originY: number;
  readonly order: number;
};

type VerticalRange = {
  readonly start: number;
  readonly end: number;
  readonly displacement: number;
  readonly originX: number;
  readonly originY: number;
  readonly order: number;
};

type WidthStore = {
  readonly singles: Map<number, WidthSingle>;
  readonly intervals: WidthRange[];
  readonly defaultWidth: number;
};

type VerticalStore = {
  readonly singles: Map<number, VerticalSingle>;
  readonly intervals: VerticalRange[];
  readonly defaultDisplacement: number;
  readonly defaultOriginY: number;
};

function asArray(value: PdfObject): PdfArray | undefined {
  if (value !== null && typeof value === 'object' && value.kind === 'array') return value;
  return undefined;
}

function readNumber(document: CosDocument, object: PdfObject | undefined): number | undefined {
  if (object === undefined) return undefined;
  const value = document.resolve(object);
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}

function parseHorizontalWidths(document: CosDocument, dictionary: PdfDictionary): WidthStore {
  const dwValue = readNumber(document, dictionary.entries.get('DW'));
  const defaultWidth =
    dwValue !== undefined && dwValue >= 0
      ? dwValue / WIDTH_UNITS
      : DEFAULT_HORIZONTAL_WIDTH / WIDTH_UNITS;
  const singles = new Map<number, WidthSingle>();
  const intervals: WidthRange[] = [];
  let order = 0;
  let steps = 0;
  const wEntry = dictionary.entries.get('W');
  if (wEntry === undefined) {
    return { singles, intervals, defaultWidth };
  }
  const array = asArray(document.resolve(wEntry));
  if (array === undefined) return { singles, intervals, defaultWidth };
  let index = 0;
  while (index < array.items.length) {
    steps += 1;
    if (steps > MAX_METRIC_STEPS) {
      throw new FontError(`La tabla /W supera el tope de ${MAX_METRIC_STEPS} elementos`);
    }
    const firstItem = array.items[index];
    const first = readNumber(document, firstItem);
    if (first === undefined || !Number.isInteger(first) || first < 0) {
      index += 1;
      continue;
    }
    const secondObject = array.items[index + 1];
    if (secondObject === undefined) break;
    const secondValue = document.resolve(secondObject);
    const nested = asArray(secondValue);
    if (nested !== undefined) {
      let cid = first;
      for (let itemIndex = 0; itemIndex < nested.items.length && cid <= MAX_CID; itemIndex++) {
        steps += 1;
        if (steps > MAX_METRIC_STEPS) {
          throw new FontError(`La tabla /W supera el tope de ${MAX_METRIC_STEPS} elementos`);
        }
        const width = readNumber(document, nested.items[itemIndex]);
        if (width !== undefined) {
          singles.set(cid, { width: width / WIDTH_UNITS, order });
          order += 1;
        }
        cid += 1;
      }
      index += 2;
      continue;
    }
    const last = readNumber(document, secondObject);
    const width = readNumber(document, array.items[index + 2]);
    if (last !== undefined && width !== undefined && Number.isInteger(last) && last >= first) {
      if (first <= MAX_CID) {
        intervals.push({
          start: first,
          end: Math.min(last, MAX_CID),
          width: width / WIDTH_UNITS,
          order,
        });
        order += 1;
      }
      index += 3;
      continue;
    }
    index += 1;
  }
  return { singles, intervals, defaultWidth };
}

function parseVerticalMetrics(document: CosDocument, dictionary: PdfDictionary): VerticalStore {
  let defaultOriginY = DEFAULT_VERTICAL_ORIGIN_Y / WIDTH_UNITS;
  let defaultDisplacement = DEFAULT_VERTICAL_DISPLACEMENT / WIDTH_UNITS;
  const dw2Array = asArray(document.resolve(dictionary.entries.get('DW2') ?? null));
  if (dw2Array !== undefined) {
    const origin = readNumber(document, dw2Array.items[0]);
    const displacement = readNumber(document, dw2Array.items[1]);
    if (origin !== undefined) defaultOriginY = origin / WIDTH_UNITS;
    if (displacement !== undefined) defaultDisplacement = displacement / WIDTH_UNITS;
  }
  const singles = new Map<number, VerticalSingle>();
  const intervals: VerticalRange[] = [];
  let order = 0;
  let steps = 0;
  const w2Entry = dictionary.entries.get('W2');
  if (w2Entry === undefined) {
    return { singles, intervals, defaultDisplacement, defaultOriginY };
  }
  const array = asArray(document.resolve(w2Entry));
  if (array === undefined) {
    return { singles, intervals, defaultDisplacement, defaultOriginY };
  }
  let index = 0;
  while (index < array.items.length) {
    steps += 1;
    if (steps > MAX_METRIC_STEPS) {
      throw new FontError(`La tabla /W2 supera el tope de ${MAX_METRIC_STEPS} elementos`);
    }
    const first = readNumber(document, array.items[index]);
    if (first === undefined || !Number.isInteger(first) || first < 0) {
      index += 1;
      continue;
    }
    const secondObject = array.items[index + 1];
    if (secondObject === undefined) break;
    const nested = asArray(document.resolve(secondObject));
    if (nested !== undefined) {
      let cid = first;
      for (
        let itemIndex = 0;
        itemIndex + 2 < nested.items.length && cid <= MAX_CID;
        itemIndex += 3
      ) {
        steps += 3;
        if (steps > MAX_METRIC_STEPS) {
          throw new FontError(`La tabla /W2 supera el tope de ${MAX_METRIC_STEPS} elementos`);
        }
        const displacement = readNumber(document, nested.items[itemIndex]);
        const originX = readNumber(document, nested.items[itemIndex + 1]);
        const originY = readNumber(document, nested.items[itemIndex + 2]);
        if (displacement !== undefined && originX !== undefined && originY !== undefined) {
          singles.set(cid, {
            displacement: displacement / WIDTH_UNITS,
            originX: originX / WIDTH_UNITS,
            originY: originY / WIDTH_UNITS,
            order,
          });
          order += 1;
        }
        cid += 1;
      }
      index += 2;
      continue;
    }
    const last = readNumber(document, secondObject);
    const displacement = readNumber(document, array.items[index + 2]);
    const originX = readNumber(document, array.items[index + 3]);
    const originY = readNumber(document, array.items[index + 4]);
    if (
      last !== undefined &&
      displacement !== undefined &&
      originX !== undefined &&
      originY !== undefined &&
      Number.isInteger(last) &&
      last >= first
    ) {
      if (first <= MAX_CID) {
        intervals.push({
          start: first,
          end: Math.min(last, MAX_CID),
          displacement: displacement / WIDTH_UNITS,
          originX: originX / WIDTH_UNITS,
          originY: originY / WIDTH_UNITS,
          order,
        });
        order += 1;
      }
      index += 5;
      continue;
    }
    index += 1;
  }
  return { singles, intervals, defaultDisplacement, defaultOriginY };
}

export function parseCidMetrics(document: CosDocument, dictionary: PdfDictionary): CidMetrics {
  const horizontal = parseHorizontalWidths(document, dictionary);
  const vertical = parseVerticalMetrics(document, dictionary);
  const horizontalRanges = buildRangeIndex(horizontal.intervals);
  const verticalRanges = buildRangeIndex(vertical.intervals);

  const horizontalWidth = (cid: number): number => {
    const single = horizontal.singles.get(cid);
    const range = lookupRangeIndex(horizontalRanges, cid);
    const singleOrder = single?.order ?? -1;
    const rangeOrder = range?.order ?? -1;
    if (single !== undefined && singleOrder >= rangeOrder) return single.width;
    if (range !== undefined) return range.width;
    return horizontal.defaultWidth;
  };

  return {
    horizontalWidth,
    declaresWidth: (cid) =>
      horizontal.singles.has(cid) || lookupRangeIndex(horizontalRanges, cid) !== undefined,
    verticalMetrics(cid, out): void {
      const single = vertical.singles.get(cid);
      const range = lookupRangeIndex(verticalRanges, cid);
      const singleOrder = single?.order ?? -1;
      const rangeOrder = range?.order ?? -1;
      if (single !== undefined && singleOrder >= rangeOrder) {
        out.displacement = single.displacement;
        out.originX = single.originX;
        out.originY = single.originY;
        return;
      }
      if (range !== undefined) {
        out.displacement = range.displacement;
        out.originX = range.originX;
        out.originY = range.originY;
        return;
      }
      out.displacement = vertical.defaultDisplacement;
      out.originX = horizontalWidth(cid) / 2;
      out.originY = vertical.defaultOriginY;
    },
  };
}
