import type { CosDocument } from './document.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import {
  asDictionary,
  inheritAttributes,
  type InheritableAttributes,
  NO_ATTRIBUTES,
  type PageAttributes,
  resolveAttributes,
} from './page-attributes.ts';
import { PdfError } from './pdf-error.ts';

export type Page = PageAttributes & {
  readonly kind: 'page';
  readonly dictionary: PdfDictionary;
};

export type BrokenPage = {
  readonly kind: 'broken';
  readonly error: PdfError;
};

const MAX_PAGE_TREE_NODES = 4_000_000;

const MISSING_NODE: BrokenPage = {
  kind: 'broken',
  error: new PdfError('Se esperaba un nodo del árbol de páginas'),
};

type PendingNode = {
  readonly object: PdfObject;
  readonly parent: InheritableAttributes;
};

type PendingStep = PendingNode | { readonly object: undefined; readonly leaving: PdfDictionary };

type ReadLeaf = {
  readonly parent: InheritableAttributes;
  readonly page: Page | BrokenPage;
};

type NodeRead =
  | {
      readonly kind: 'branch';
      readonly dictionary: PdfDictionary;
      readonly kids: readonly PdfObject[];
    }
  | { readonly kind: 'leaf'; readonly dictionary: PdfDictionary }
  | { readonly kind: 'broken'; readonly error: PdfError };

export function readPages(document: CosDocument): readonly (Page | BrokenPage)[] {
  const root = readRoot(document);
  const pages: (Page | BrokenPage)[] = [];
  const ancestors = new Set<PdfDictionary>();
  const leaves = new Map<PdfDictionary, ReadLeaf>();
  const pending: PendingStep[] = [{ object: root, parent: NO_ATTRIBUTES }];
  let nodeCount = 1;
  let cycle: PdfError | undefined;

  while (pending.length > 0) {
    document.checkOpenDeadline();
    const node = pending.pop();
    if (node === undefined) break;
    if (node.object === undefined) {
      ancestors.delete(node.leaving);
      continue;
    }
    const read = readNode(document, node.object);
    if (read.kind === 'broken') {
      pages.push(read);
      continue;
    }
    if (read.kind === 'leaf') {
      pages.push(readLeaf(document, read.dictionary, node, leaves));
      continue;
    }
    const attributes = inheritAttributes(read.dictionary, node.parent);
    if (ancestors.has(read.dictionary)) {
      cycle ??= cycleError(node.object);
      continue;
    }
    ancestors.add(read.dictionary);
    pending.push({ object: undefined, leaving: read.dictionary });
    nodeCount += read.kids.length;
    if (nodeCount > MAX_PAGE_TREE_NODES) {
      throw new PdfError('El árbol de páginas supera el máximo de nodos');
    }
    for (let index = read.kids.length - 1; index >= 0; index -= 1) {
      const child = read.kids[index];
      if (child !== undefined) pending.push({ object: child, parent: attributes });
    }
  }

  if (pages.length === 0 && cycle !== undefined) throw cycle;
  document.finishOpening();
  return pages;
}

function readRoot(document: CosDocument): PdfObject {
  const catalog = asDictionary(document.resolve(document.trailer.entries.get('Root') ?? null));
  if (catalog === undefined) throw new PdfError('Falta el catálogo del documento');
  const root = catalog.entries.get('Pages') ?? null;
  if (asDictionary(document.resolve(root)) === undefined) {
    throw new PdfError('Falta la raíz del árbol de páginas');
  }
  return root;
}

function readNode(document: CosDocument, object: PdfObject): NodeRead {
  try {
    const dictionary = asDictionary(document.resolve(object));
    if (dictionary === undefined) {
      return MISSING_NODE;
    }
    const type = readType(document, dictionary);
    if (type === 'Page') return { kind: 'leaf', dictionary };
    const kids = readKids(document, dictionary);
    if (kids !== undefined) return { kind: 'branch', dictionary, kids };
    if (type === 'Pages') {
      return {
        kind: 'broken',
        error: new PdfError('Falta /Kids en un nodo del árbol de páginas'),
      };
    }
    return { kind: 'leaf', dictionary };
  } catch (error) {
    if (error instanceof PdfError) return { kind: 'broken', error };
    throw error;
  }
}

function readType(document: CosDocument, dictionary: PdfDictionary): string | undefined {
  const object = dictionary.entries.get('Type');
  if (object === undefined) return undefined;
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object' || value.kind !== 'name') return undefined;
  return value.value;
}

function readKids(
  document: CosDocument,
  dictionary: PdfDictionary,
): readonly PdfObject[] | undefined {
  const object = dictionary.entries.get('Kids');
  if (object === undefined) return undefined;
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') return undefined;
  return value.items;
}

function readLeaf(
  document: CosDocument,
  dictionary: PdfDictionary,
  node: PendingNode,
  leaves: Map<PdfDictionary, ReadLeaf>,
): Page | BrokenPage {
  const known = leaves.get(dictionary);
  if (known !== undefined && known.parent === node.parent) return known.page;
  const page = readPage(document, dictionary, inheritAttributes(dictionary, node.parent));
  if (isReference(node.object)) leaves.set(dictionary, { parent: node.parent, page });
  return page;
}

function isReference(object: PdfObject): boolean {
  return object !== null && typeof object === 'object' && object.kind === 'reference';
}

function readPage(
  document: CosDocument,
  dictionary: PdfDictionary,
  attributes: InheritableAttributes,
): Page | BrokenPage {
  try {
    const resolved = resolveAttributes(document, attributes, dictionary);
    return {
      kind: 'page',
      dictionary,
      resources: resolved.resources,
      mediaBox: resolved.mediaBox,
      cropBox: resolved.cropBox,
      rotation: resolved.rotation,
      userUnit: resolved.userUnit,
    };
  } catch (error) {
    if (error instanceof PdfError) return { kind: 'broken', error };
    throw error;
  }
}

function cycleError(object: PdfObject): PdfError {
  if (object !== null && typeof object === 'object' && object.kind === 'reference') {
    return new PdfError(`El árbol de páginas repite el objeto ${object.objectNumber}`);
  }
  return new PdfError('El árbol de páginas repite un nodo');
}
