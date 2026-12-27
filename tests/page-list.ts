import type { CosDocument } from '../src/cos/document.ts';
import { type BrokenPage, type Page, readPageTree } from '../src/cos/page-tree.ts';

export function readPages(document: CosDocument): (Page | BrokenPage)[] {
  const tree = readPageTree(document);
  return Array.from({ length: tree.pageCount }, (_, index) => {
    const page = tree.page(index);
    if (page === undefined) throw new Error(`Falta la página ${index + 1}`);
    return page;
  });
}
