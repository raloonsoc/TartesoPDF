import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { readNumbersArray } from './function-values.ts';

export function readOptionalEntry(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  length: number,
): number[] | undefined {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) return undefined;
  try {
    const numbers = readNumbersArray(document, entry, `/${key}`);
    return numbers.length === length ? numbers : undefined;
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return undefined;
  }
}
