import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';

const MAX_DEPTH = 8;

const FAMILY_COMPONENTS: ReadonlyMap<string, number> = new Map([
  ['DeviceGray', 1],
  ['DeviceRGB', 3],
  ['DeviceCMYK', 4],
  ['CalGray', 1],
  ['CalRGB', 3],
  ['Lab', 3],
  ['Indexed', 1],
  ['Separation', 1],
]);

export function declaredComponentCount(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  colorSpace: PdfObject,
): number | undefined {
  try {
    return countAt(document, resources, colorSpace, 0);
  } catch (error) {
    if (error instanceof PdfError) return undefined;
    throw error;
  }
}

function countAt(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  object: PdfObject,
  depth: number,
): number | undefined {
  if (depth >= MAX_DEPTH) return undefined;
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object') return undefined;
  if (value.kind === 'name') {
    const direct = FAMILY_COMPONENTS.get(value.value);
    if (direct !== undefined) return direct;
    const spaces = asDictionary(document.resolve(resources?.entries.get('ColorSpace') ?? null));
    const entry = spaces?.entries.get(value.value);
    return entry === undefined ? undefined : countAt(document, resources, entry, depth + 1);
  }
  if (value.kind !== 'array') return undefined;
  const family = document.resolve(value.items[0] ?? null);
  if (family === null || typeof family !== 'object' || family.kind !== 'name') return undefined;
  if (family.value === 'ICCBased') return iccComponentCount(document, value.items[1] ?? null);
  if (family.value === 'DeviceN') {
    const names = document.resolve(value.items[1] ?? null);
    if (names === null || typeof names !== 'object' || names.kind !== 'array') return undefined;
    return names.items.length;
  }
  return FAMILY_COMPONENTS.get(family.value);
}

function iccComponentCount(document: CosDocument, object: PdfObject): number | undefined {
  const profile = document.resolve(object);
  if (profile === null || typeof profile !== 'object' || profile.kind !== 'stream') {
    return undefined;
  }
  const count = document.resolve(profile.dictionary.entries.get('N') ?? null);
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : undefined;
}
