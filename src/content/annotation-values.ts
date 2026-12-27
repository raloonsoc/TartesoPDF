import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfName, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';

export const ITEM_WORK = 64;

export function pdfName(value: string): PdfName {
  return { kind: 'name', value };
}

export function pdfDictionary(entries: readonly (readonly [string, PdfObject])[]): PdfDictionary {
  return { kind: 'dictionary', entries: new Map(entries) };
}

export function resolveEntry(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
  key: string,
): PdfObject {
  return document.resolve(dictionary?.entries.get(key) ?? null);
}

export function dictionaryEntry(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
  key: string,
): PdfDictionary | undefined {
  return asDictionary(resolveEntry(document, dictionary, key));
}

export function nameEntry(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
  key: string,
): string | undefined {
  const value = resolveEntry(document, dictionary, key);
  if (value === null || typeof value !== 'object' || value.kind !== 'name') return undefined;
  return value.value;
}

export function numberEntry(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
  key: string,
): number | undefined {
  const value = resolveEntry(document, dictionary, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function arrayItems(
  document: CosDocument,
  object: PdfObject,
): readonly PdfObject[] | undefined {
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') return undefined;
  return value.items;
}

export function numberList(
  document: CosDocument,
  object: PdfObject,
  maxItems: number,
): readonly number[] | undefined {
  const items = arrayItems(document, object);
  if (items === undefined) return undefined;
  const read = items.slice(0, maxItems);
  document.chargeWork((read.length + 1) * ITEM_WORK);
  const numbers: number[] = [];
  for (const item of read) {
    const value = document.resolve(item);
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    numbers.push(value);
  }
  return numbers;
}
