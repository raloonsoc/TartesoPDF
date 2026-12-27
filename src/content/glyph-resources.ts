import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';

const RESOURCE_ENTRY_WORK = 64;

export function mergeResources(
  document: CosDocument,
  preferred: PdfDictionary | undefined,
  fallback: PdfDictionary,
): PdfDictionary {
  if (preferred === undefined) return fallback;
  const entries = new Map<string, PdfObject>(fallback.entries);
  for (const [category, entry] of preferred.entries) {
    const own = asDictionary(document.resolve(entry));
    const inherited = asDictionary(document.resolve(fallback.entries.get(category) ?? null));
    if (own === undefined || inherited === undefined) {
      entries.set(category, entry);
      continue;
    }
    document.chargeWork((own.entries.size + inherited.entries.size) * RESOURCE_ENTRY_WORK);
    entries.set(category, {
      kind: 'dictionary',
      entries: new Map([...inherited.entries, ...own.entries]),
    });
  }
  return { kind: 'dictionary', entries };
}
