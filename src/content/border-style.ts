import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import {
  arrayItems,
  dictionaryEntry,
  nameEntry,
  numberEntry,
  numberList,
} from './annotation-values.ts';
import { formatNumber } from './generated-appearance.ts';

const MAX_DASH_ITEMS = 16;
const MAX_BORDER_WIDTH = 1000;
const DEFAULT_DASH = 3;
const BORDER_ITEMS = 3;
const COLOR_OPERATORS: ReadonlyMap<number, readonly [string, string]> = new Map([
  [1, ['g', 'G']],
  [3, ['rg', 'RG']],
  [4, ['k', 'K']],
]);

export type BorderStyle = {
  readonly width: number;
  readonly kind: 'solid' | 'dashed' | 'beveled' | 'inset' | 'underline';
  readonly dash: readonly number[];
};

export function readBorderStyle(document: CosDocument, annotation: PdfDictionary): BorderStyle {
  const style = dictionaryEntry(document, annotation, 'BS');
  if (style !== undefined) return fromStyleDictionary(document, style);
  const border = arrayItems(document, annotation.entries.get('Border') ?? null);
  if (border === undefined) return { width: 1, kind: 'solid', dash: [] };
  const width = document.resolve(border[BORDER_ITEMS - 1] ?? null);
  const dash = dashList(document, border[BORDER_ITEMS] ?? null);
  return {
    width: clampWidth(typeof width === 'number' ? width : 1),
    kind: dash === undefined ? 'solid' : 'dashed',
    dash: dash ?? [],
  };
}

function fromStyleDictionary(document: CosDocument, style: PdfDictionary): BorderStyle {
  const width = clampWidth(numberEntry(document, style, 'W') ?? 1);
  switch (nameEntry(document, style, 'S')) {
    case 'D': {
      const dash = dashList(document, style.entries.get('D') ?? null) ?? [DEFAULT_DASH];
      return { width, kind: 'dashed', dash };
    }
    case 'B':
      return { width, kind: 'beveled', dash: [] };
    case 'I':
      return { width, kind: 'inset', dash: [] };
    case 'U':
      return { width, kind: 'underline', dash: [] };
    default:
      return { width, kind: 'solid', dash: [] };
  }
}

function clampWidth(width: number): number {
  return Number.isFinite(width) ? Math.min(Math.max(width, 0), MAX_BORDER_WIDTH) : 0;
}

function dashList(document: CosDocument, object: PdfObject): readonly number[] | undefined {
  const dash = numberList(document, object, MAX_DASH_ITEMS);
  if (
    dash === undefined ||
    !dash.every((value) => value >= 0) ||
    !dash.some((value) => value > 0)
  ) {
    return undefined;
  }
  return dash;
}

export function dashOperator(dash: readonly number[]): string {
  return `[${dash.map(formatNumber).join(' ')}] 0 d`;
}

export function colorOperator(
  document: CosDocument,
  object: PdfObject | undefined,
  paint: 'fill' | 'stroke',
): string | undefined {
  const components = numberList(document, object ?? null, COLOR_OPERATORS.size + 2);
  if (components === undefined) return undefined;
  const operators = COLOR_OPERATORS.get(components.length);
  if (operators === undefined) return undefined;
  return `${components.map(formatNumber).join(' ')} ${operators[paint === 'fill' ? 0 : 1]}`;
}
