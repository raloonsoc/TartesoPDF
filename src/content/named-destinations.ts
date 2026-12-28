import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';

export type NamedDestinations = {
  readonly names: ReadonlyMap<string, PdfObject>;
  readonly strings: ReadonlyMap<string, PdfObject>;
};

type NameTreeState = {
  examined: number;
};

const MAX_NAMED_DESTINATIONS = 8192;
const MAX_NAME_TREE_NODES = 1024;
const MAX_NAME_TREE_DEPTH = 32;
const MAX_DESTINATION_NAME_BYTES = 1024;
const MAX_DESTINATION_NAME_LENGTH = 256;
const ENTRY_WORK = 64;
const NAME_TREE_WORK = 32;

type PendingNode = {
  readonly object: PdfObject;
  readonly depth: number;
};

export function destinationBytesKey(bytes: Uint8Array): string {
  let key = '';
  for (let index = 0; index < bytes.length; index += 1) {
    key += String.fromCharCode(bytes[index] ?? 0);
  }
  return key;
}

export function readNamedDestinations(document: CosDocument): NamedDestinations {
  const names = new Map<string, PdfObject>();
  const strings = new Map<string, PdfObject>();
  let catalog: PdfDictionary | undefined;
  try {
    catalog = asDictionary(document.resolve(document.trailer.entries.get('Root') ?? null));
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return { names, strings };
  }
  if (catalog === undefined) return { names, strings };
  let namesDictionary: PdfDictionary | undefined;
  try {
    namesDictionary = asDictionary(document.resolve(catalog.entries.get('Names') ?? null));
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    namesDictionary = undefined;
  }
  if (namesDictionary !== undefined) {
    const dests = namesDictionary.entries.get('Dests');
    if (dests !== undefined) {
      readNameTree(document, dests, strings, { examined: 0 });
    }
  }
  let legacy: PdfDictionary | undefined;
  try {
    legacy = asDictionary(document.resolve(catalog.entries.get('Dests') ?? null));
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    legacy = undefined;
  }
  if (legacy !== undefined) {
    readLegacyDestinations(document, legacy, names);
  }
  return { names, strings };
}

function readLegacyDestinations(
  document: CosDocument,
  legacy: PdfDictionary,
  destinations: Map<string, PdfObject>,
): void {
  let examined = 0;
  for (const [name, value] of legacy.entries) {
    if (examined >= MAX_NAMED_DESTINATIONS) break;
    examined += 1;
    document.chargeWork(ENTRY_WORK);
    if (name.length === 0 || name.length > MAX_DESTINATION_NAME_LENGTH) continue;
    if (!destinations.has(name)) destinations.set(name, value);
  }
}

function readNameTree(
  document: CosDocument,
  root: PdfObject,
  destinations: Map<string, PdfObject>,
  state: NameTreeState,
): void {
  const pending: PendingNode[] = [{ object: root, depth: 0 }];
  const visited = new Set<PdfDictionary>();
  let nodeCount = 0;
  while (pending.length > 0) {
    const pendingNode = pending.pop();
    if (pendingNode === undefined) break;
    if (pendingNode.depth > MAX_NAME_TREE_DEPTH) continue;
    if (nodeCount >= MAX_NAME_TREE_NODES) break;
    nodeCount += 1;
    document.chargeWork(NAME_TREE_WORK);
    let dictionary: PdfDictionary | undefined;
    try {
      dictionary = asDictionary(document.resolve(pendingNode.object));
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      continue;
    }
    if (dictionary === undefined || visited.has(dictionary)) continue;
    visited.add(dictionary);
    readNameTreeEntries(document, dictionary, destinations, state);
    if (state.examined >= MAX_NAMED_DESTINATIONS) break;
    let kids: readonly PdfObject[] | undefined;
    try {
      const value = document.resolve(dictionary.entries.get('Kids') ?? null);
      if (value !== null && typeof value === 'object' && value.kind === 'array') {
        kids = value.items;
      }
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      kids = undefined;
    }
    if (kids === undefined) continue;
    for (let index = kids.length - 1; index >= 0; index -= 1) {
      if (pending.length + nodeCount >= MAX_NAME_TREE_NODES) break;
      const kid = kids[index];
      if (kid !== undefined) pending.push({ object: kid, depth: pendingNode.depth + 1 });
    }
  }
}

function readNameTreeEntries(
  document: CosDocument,
  dictionary: PdfDictionary,
  destinations: Map<string, PdfObject>,
  state: NameTreeState,
): void {
  let names: readonly PdfObject[] | undefined;
  try {
    const value = document.resolve(dictionary.entries.get('Names') ?? null);
    if (value !== null && typeof value === 'object' && value.kind === 'array') {
      names = value.items;
    }
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return;
  }
  if (names === undefined) return;
  for (let index = 0; index + 1 < names.length; index += 2) {
    if (state.examined >= MAX_NAMED_DESTINATIONS) break;
    state.examined += 1;
    document.chargeWork(ENTRY_WORK);
    const keyObject = names[index];
    const valueObject = names[index + 1];
    if (keyObject === undefined || valueObject === undefined) continue;
    let key: string | undefined;
    try {
      key = nameTreeKey(document, document.resolve(keyObject));
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      key = undefined;
    }
    if (key === undefined) continue;
    if (!destinations.has(key)) destinations.set(key, valueObject);
  }
}

function nameTreeKey(document: CosDocument, value: PdfObject): string | undefined {
  if (value === null || typeof value !== 'object' || value.kind !== 'string') return undefined;
  const bytes = value.bytes;
  if (bytes.length === 0 || bytes.length > MAX_DESTINATION_NAME_BYTES) return undefined;
  document.chargeWork(bytes.length * 4);
  return destinationBytesKey(bytes);
}
