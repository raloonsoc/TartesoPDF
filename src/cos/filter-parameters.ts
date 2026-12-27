import type { PdfDictionary, PdfObject } from './objects.ts';
import { PdfError } from './pdf-error.ts';

export type Resolve = (object: PdfObject) => PdfObject;

export function readParameter(
  dictionary: PdfDictionary | null,
  key: string,
  defaultValue: number,
  resolve: Resolve,
): number {
  const value = resolve(dictionary?.entries.get(key) ?? null);
  if (value === null) return defaultValue;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new PdfError(`Se esperaba un entero en /${key}`);
  }
  return value;
}

export function readFlag(
  dictionary: PdfDictionary | null,
  key: string,
  defaultValue: boolean,
  resolve: Resolve,
): boolean {
  const value = resolve(dictionary?.entries.get(key) ?? null);
  if (value === null) return defaultValue;
  if (typeof value !== 'boolean') throw new PdfError(`Se esperaba un booleano en /${key}`);
  return value;
}
