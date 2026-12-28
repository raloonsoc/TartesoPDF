import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { nameEntry } from './annotation-values.ts';
import {
  type DestinationContext,
  type LinkDestination,
  readDestination,
} from './link-destination.ts';
import { decodeTextString } from './text-string.ts';

export type OutlineEntry = {
  readonly title: string;
  readonly destination: LinkDestination | undefined;
  readonly children: readonly OutlineEntry[];
};

const MAX_OUTLINE_ITEMS = 10_000;
const MAX_OUTLINE_DEPTH = 64;
const MAX_TITLE_BYTES = 4096;
const MAX_TITLE_LENGTH = 1024;
const OUTLINE_ITEM_WORK = 64;

export function readOutline(
  document: CosDocument,
  context: DestinationContext,
): readonly OutlineEntry[] {
  let root: PdfDictionary | undefined;
  try {
    const catalog = asDictionary(document.resolve(document.trailer.entries.get('Root') ?? null));
    if (catalog === undefined) return [];
    root = asDictionary(document.resolve(catalog.entries.get('Outlines') ?? null));
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return [];
  }
  if (root === undefined) return [];
  const visited = new Set<PdfDictionary>();
  let count = 0;
  const readLevel = (first: PdfObject | undefined, depth: number): OutlineEntry[] => {
    const entries: OutlineEntry[] = [];
    let current = first;
    let guard = 0;
    while (
      current !== undefined &&
      current !== null &&
      depth <= MAX_OUTLINE_DEPTH &&
      count < MAX_OUTLINE_ITEMS &&
      guard < MAX_OUTLINE_ITEMS
    ) {
      guard += 1;
      let dictionary: PdfDictionary | undefined;
      try {
        dictionary = asDictionary(document.resolve(current));
      } catch (error) {
        if (!(error instanceof PdfError)) throw error;
        break;
      }
      if (dictionary === undefined || visited.has(dictionary)) break;
      visited.add(dictionary);
      count += 1;
      document.chargeWork(OUTLINE_ITEM_WORK);
      const title = readTitle(document, dictionary.entries.get('Title'));
      const destination = readEntryDestination(document, dictionary, context);
      let children: OutlineEntry[] = [];
      if (depth < MAX_OUTLINE_DEPTH && count < MAX_OUTLINE_ITEMS) {
        try {
          children = readLevel(dictionary.entries.get('First'), depth + 1);
        } catch (error) {
          if (!(error instanceof PdfError)) throw error;
          children = [];
        }
      }
      entries.push({ title, destination, children });
      current = dictionary.entries.get('Next');
    }
    return entries;
  };
  try {
    return readLevel(root.entries.get('First'), 0);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return [];
  }
}

function readEntryDestination(
  document: CosDocument,
  dictionary: PdfDictionary,
  context: DestinationContext,
): LinkDestination | undefined {
  try {
    const dest = dictionary.entries.get('Dest');
    if (dest !== undefined && dest !== null) return readDestination(dest, context);
    const action = asDictionary(document.resolve(dictionary.entries.get('A') ?? null));
    if (action === undefined) return undefined;
    if (nameEntry(document, action, 'S') !== 'GoTo') return undefined;
    const actionDest = action.entries.get('D');
    if (actionDest === undefined || actionDest === null) return undefined;
    return readDestination(actionDest, context);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return undefined;
  }
}

function readTitle(document: CosDocument, entry: PdfObject | undefined): string {
  if (entry === undefined) return '';
  try {
    const value = document.resolve(entry);
    if (value === null || typeof value !== 'object') return '';
    if (value.kind === 'name') {
      const raw = value.value.slice(0, MAX_TITLE_LENGTH);
      document.chargeWork(raw.length * 8);
      return cleanTitle(raw);
    }
    if (value.kind !== 'string') return '';
    const bytes = value.bytes.subarray(0, MAX_TITLE_BYTES);
    document.chargeWork(bytes.length * 8);
    return cleanTitle(decodeTextString(bytes).slice(0, MAX_TITLE_LENGTH));
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return '';
  }
}

function cleanTitle(value: string): string {
  let result = '';
  let pendingSpace = false;
  const limit = Math.min(value.length, MAX_TITLE_LENGTH);
  for (let index = 0; index < limit; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace && result.length > 0) result += ' ';
    pendingSpace = false;
    result += value[index] ?? '';
  }
  return result.trim().slice(0, MAX_TITLE_LENGTH);
}
