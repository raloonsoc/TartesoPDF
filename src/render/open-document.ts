import { CosDocument } from '../cos/document.ts';
import type { BrokenPage, Page } from '../cos/page-tree.ts';
import { readPages } from '../cos/page-tree.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { RasterError } from '../raster/raster-error.ts';
import { renderPage, type RenderPageResult } from './render-page.ts';

export type OpenedDocument = {
  readonly pageCount: number;
  renderPage(index: number, longSidePixels: number): RenderPageResult;
};

export class DocumentError extends Error {
  override readonly name = 'DocumentError';
}

export class PageError extends Error {
  override readonly name = 'PageError';
}

export function openDocument(bytes: Uint8Array): OpenedDocument {
  let document: CosDocument;
  let pages: readonly (Page | BrokenPage)[];
  try {
    document = CosDocument.open(bytes);
    pages = readPages(document);
  } catch (error) {
    if (error instanceof PdfError) throw new DocumentError(error.message, { cause: error });
    throw error;
  }
  return {
    pageCount: pages.length,
    renderPage(index: number, longSidePixels: number): RenderPageResult {
      return renderIndexedPage(document, pages, index, longSidePixels);
    },
  };
}

function renderIndexedPage(
  document: CosDocument,
  pages: readonly (Page | BrokenPage)[],
  index: number,
  longSidePixels: number,
): RenderPageResult {
  const page = Number.isInteger(index) ? pages[index] : undefined;
  if (page === undefined) {
    throw new PageError(`La página ${index + 1} no existe; el documento tiene ${pages.length}`);
  }
  if (page.kind === 'broken') {
    throw new PageError(page.error.message, { cause: page.error });
  }
  try {
    return renderPage(document, page, longSidePixels);
  } catch (error) {
    if (error instanceof PdfError || error instanceof RasterError) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  }
}
