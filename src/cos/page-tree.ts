import type { CosDocument } from './document.ts';
import type { PdfDictionary, PdfObject, PdfReference } from './objects.ts';
import {
  asDictionary,
  inheritAttributes,
  type PageAttributes,
  resolveAttributes,
} from './page-attributes.ts';
import { type BrokenNode, readPageNode } from './page-node.ts';
import { BROKEN_LEAF, type PageLeaves, walkPageTree } from './page-walk.ts';
import { PdfError } from './pdf-error.ts';
import { MAX_OBJECT_NUMBER } from './xref-section.ts';

export type Page = PageAttributes & {
  readonly kind: 'page';
  readonly dictionary: PdfDictionary;
};

export type BrokenPage = BrokenNode;

export type PageTree = {
  readonly pageCount: number;
  page(index: number): Page | BrokenPage | undefined;
  indexOf(reference: PdfReference): number | undefined;
};

const UNREADABLE_PAGE: BrokenPage = {
  kind: 'broken',
  error: new PdfError('No se pudo leer el nodo de la página al recorrer el árbol'),
};

type ReadPages = Map<PdfDictionary, Map<number, Page | BrokenPage>>;

const MAX_MAP_INDEXED_PAGES = 250_000;
const MAX_DENSE_INDEX_ENTRIES = 1_000_000;

function referenceKey(reference: PdfReference): string {
  return `${reference.objectNumber}:${reference.generation}`;
}

export function readPageTree(document: CosDocument): PageTree {
  const leaves = walkPageTree(document, readRoot(document));
  document.finishOpening();
  const read: ReadPages = new Map();
  let indexes: Map<string, number> | undefined;
  let denseIndexes: Int32Array | undefined;
  let otherIndexes: Map<string, number> | undefined;
  let indexed = false;
  const ensureIndexes = (): void => {
    if (indexed) return;
    indexed = true;
    const count = leaves.handles.length;
    if (count <= MAX_MAP_INDEXED_PAGES) {
      indexes = new Map<string, number>();
      for (let index = 0; index < count; index += 1) {
        const handle = leaves.handles.at(index);
        if (handle === undefined) continue;
        const object = leaves.nodes.object(handle);
        if (object === null || typeof object !== 'object' || object.kind !== 'reference') continue;
        indexes.set(referenceKey(object), index);
      }
      return;
    }
    let maxObjectNumber = -1;
    for (let index = 0; index < count; index += 1) {
      const handle = leaves.handles.at(index);
      if (handle !== undefined && handle > maxObjectNumber) maxObjectNumber = handle;
    }
    const capacity = Math.min(MAX_DENSE_INDEX_ENTRIES, count * 2 + 1024);
    const denseSize = Math.min(maxObjectNumber + 1, capacity);
    denseIndexes = new Int32Array(denseSize).fill(-1);
    otherIndexes = new Map<string, number>();
    for (let index = 0; index < count; index += 1) {
      const handle = leaves.handles.at(index);
      if (handle === undefined) continue;
      if (handle >= 0 && handle < denseSize) {
        denseIndexes[handle] = index;
        continue;
      }
      const object = leaves.nodes.object(handle);
      if (object === null || typeof object !== 'object' || object.kind !== 'reference') continue;
      otherIndexes.set(referenceKey(object), index);
    }
  };
  return {
    pageCount: leaves.handles.length,
    page(index: number): Page | BrokenPage | undefined {
      const handle = Number.isInteger(index) && index >= 0 ? leaves.handles.at(index) : undefined;
      const context = handle === undefined ? undefined : leaves.inherited.at(index);
      if (handle === undefined || context === undefined) return undefined;
      const node = readPageNode(document, leaves.nodes.object(handle), keepAlways);
      if (node.kind === 'broken') return node;
      if (node.kind === 'branch' || context === BROKEN_LEAF) return UNREADABLE_PAGE;
      const { dictionary } = node;
      const byContext = read.get(dictionary) ?? new Map<number, Page | BrokenPage>();
      const known = byContext.get(context);
      if (known !== undefined) return known;
      const page = readPage(document, leaves, dictionary, context);
      read.set(dictionary, byContext.set(context, page));
      return page;
    },
    indexOf(reference: PdfReference): number | undefined {
      if (
        !Number.isInteger(reference.objectNumber) ||
        reference.objectNumber < 0 ||
        reference.objectNumber > MAX_OBJECT_NUMBER ||
        !Number.isInteger(reference.generation) ||
        reference.generation < 0
      ) {
        return undefined;
      }
      ensureIndexes();
      if (
        denseIndexes !== undefined &&
        reference.generation === 0 &&
        reference.objectNumber < denseIndexes.length
      ) {
        const found = denseIndexes[reference.objectNumber];
        return found !== undefined && found >= 0 ? found : undefined;
      }
      const map = denseIndexes !== undefined ? otherIndexes : indexes;
      return map?.get(referenceKey(reference));
    },
  };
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

function readPage(
  document: CosDocument,
  { nodes, contexts }: PageLeaves,
  dictionary: PdfDictionary,
  context: number,
): Page | BrokenPage {
  try {
    const inherited = contexts.attributes(context, (ancestor) =>
      asDictionary(document.resolve(nodes.object(ancestor))),
    );
    const resolved = resolveAttributes(
      document,
      inheritAttributes(dictionary, inherited),
      dictionary,
    );
    return { kind: 'page', dictionary, ...resolved };
  } catch (error) {
    if (error instanceof PdfError) return { kind: 'broken', error };
    throw error;
  }
}

function keepAlways(): boolean {
  return true;
}
