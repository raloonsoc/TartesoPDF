import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';

export type ParsedWidths = {
  readonly present: boolean;
  readonly widths: Float64Array;
  readonly missingWidth: number;
};

const SIMPLE_CODE_COUNT = 256;
const WIDTH_UNITS = 1000;
const DEFAULT_MISSING_WIDTH = 0;

export function parseFontWidths(
  document: CosDocument,
  fontDictionary: PdfDictionary,
  descriptor: PdfDictionary | undefined,
  textUnitsPerWidth = 1 / WIDTH_UNITS,
): ParsedWidths {
  const missingValue =
    readNumberEntry(document, descriptor, 'MissingWidth') ??
    readNumberEntry(document, fontDictionary, 'MissingWidth') ??
    DEFAULT_MISSING_WIDTH;
  const missingWidth = missingValue * textUnitsPerWidth;
  const widthsEntry = fontDictionary.entries.get('Widths');
  if (widthsEntry === undefined) {
    return { present: false, widths: new Float64Array(0), missingWidth };
  }
  const widthsObject = document.resolve(widthsEntry);
  if (widthsObject === null || typeof widthsObject !== 'object' || widthsObject.kind !== 'array') {
    return { present: false, widths: new Float64Array(0), missingWidth };
  }
  const firstCharValue = readNumberEntry(document, fontDictionary, 'FirstChar') ?? 0;
  const firstChar = Number.isInteger(firstCharValue) ? firstCharValue : 0;
  const widths = new Float64Array(SIMPLE_CODE_COUNT);
  for (let code = 0; code < SIMPLE_CODE_COUNT; code++) {
    let value = missingWidth;
    const index = code - firstChar;
    if (index >= 0 && index < widthsObject.items.length) {
      const itemObject = widthsObject.items[index];
      if (itemObject !== undefined) {
        const item = document.resolve(itemObject);
        if (typeof item === 'number' && Number.isFinite(item)) value = item * textUnitsPerWidth;
      }
    }
    widths[code] = value;
  }
  return { present: true, widths, missingWidth };
}

function readNumberEntry(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
  key: string,
): number | undefined {
  if (dictionary === undefined) return undefined;
  const entry: PdfObject | undefined = dictionary.entries.get(key);
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}
