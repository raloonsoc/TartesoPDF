import type { CosDocument } from './document.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import {
  asDictionary,
  inheritAttributes,
  type PageAttributes,
  resolveAttributes,
} from './page-attributes.ts';
import { type BrokenNode, readPageNode } from './page-node.ts';
import { type PageLeaves, walkPageTree } from './page-walk.ts';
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

export function readPageTree(document: CosDocument): PageTree {
  const leaves = walkPageTree(document, readRoot(document));
  document.finishOpening();
  const read = new Map<string, Page | BrokenPage>();
  return {
    pageCount: leaves.handles.length,
    page(index: number): Page | BrokenPage | undefined {
      const handle = Number.isInteger(index) && index >= 0 ? leaves.handles.at(index) : undefined;
      const context = handle === undefined ? undefined : leaves.inherited.at(index);
      if (handle === undefined || context === undefined) return undefined;
      const key = `${handle} ${context}`;
      const known = read.get(key);
      if (known !== undefined) return known;
      const page = readPage(document, leaves, handle, context);
      read.set(key, page);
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
  handle: number,
  context: number,
): Page | BrokenPage {
  const node = readPageNode(document, nodes.object(handle), keepAlways);
  if (node.kind === 'broken') return node;
  const { dictionary } = node;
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
