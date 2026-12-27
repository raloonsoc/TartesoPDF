import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';

export function readFixedNumbers(
  document: CosDocument,
  object: PdfObject,
  expected: number,
  what: string,
): number[] {
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError(`${what} no es un array`);
  }
  if (value.items.length !== expected) {
    throw new PdfError(`${what} debe tener ${expected} números`);
  }
  const numbers: number[] = [];
  for (const item of value.items) {
    const number = document.resolve(item);
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      throw new PdfError(`${what} contiene un valor no finito`);
    }
    numbers.push(number);
  }
  return numbers;
}

export function requireShadingNumber(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
): number {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) throw new PdfError(`Falta /${key} en el sombreado`);
  const value = document.resolve(entry);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PdfError(`/${key} del sombreado no es un número finito`);
  }
  return value;
}
