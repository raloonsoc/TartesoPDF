import type { CosDocument } from './document.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import {
  asDictionary,
  inheritAttributes,
  type PageAttributes,
  resolveAttributes,
} from './page-attributes.ts';
import { type BrokenNode, readPageNode } from './page-node.ts';
import { BROKEN_LEAF, type PageLeaves, walkPageTree } from './page-walk.ts';
import { PdfError } from './pdf-error.ts';

export type Page = PageAttributes & {
  readonly kind: 'page';
  readonly dictionary: PdfDictionary;
};

export type BrokenPage = BrokenNode;

export type PageTree = {
  readonly pageCount: number;
  page(index: number): Page | BrokenPage | undefined;
};

const UNREADABLE_PAGE: BrokenPage = {
  kind: 'broken',
  error: new PdfError('No se pudo leer el nodo de la página al recorrer el árbol'),
};

type ReadPages = Map<PdfDictionary, Map<number, Page | BrokenPage>>;

export function readPageTree(document: CosDocument): PageTree {
  const leaves = walkPageTree(document, readRoot(document));
  document.finishOpening();
  const read: ReadPages = new Map();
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
