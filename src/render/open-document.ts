import { CosDocument } from '../cos/document.ts';
import type { BrokenPage, Page } from '../cos/page-tree.ts';
import { readPages } from '../cos/page-tree.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { type FontCache, createFontCache } from '../content/simple-font.ts';
import { IDENTITY } from '../content/matrix.ts';
import { type PageTextGlyph, readPageText } from '../content/page-text.ts';
import { RasterError } from '../raster/raster-error.ts';
import { renderPage, type RenderPageResult } from './render-page.ts';

export type OpenedDocument = {
  readonly pageCount: number;
  renderPage(index: number, longSidePixels: number): RenderPageResult;
  pageText(index: number): PageTextGlyph[];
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
  const fonts = createFontCache(document);
  return {
    pageCount: pages.length,
    renderPage(index: number, longSidePixels: number): RenderPageResult {
      return renderIndexedPage(document, pages, index, longSidePixels, fonts);
    },
    pageText(index: number): PageTextGlyph[] {
      return readIndexedPageText(document, pages, index, fonts);
    },
  };
}

function pageForIndex(pages: readonly (Page | BrokenPage)[], index: number): Page {
  const page = Number.isInteger(index) ? pages[index] : undefined;
  if (page === undefined) {
    throw new PageError(`La página ${index + 1} no existe; el documento tiene ${pages.length}`);
  }
  if (page.kind === 'broken') {
    throw new PageError(page.error.message, { cause: page.error });
  }
  return page;
}

function renderIndexedPage(
  document: CosDocument,
  pages: readonly (Page | BrokenPage)[],
  index: number,
  longSidePixels: number,
  fonts: FontCache,
): RenderPageResult {
  const page = pageForIndex(pages, index);
  try {
    return renderPage(document, page, longSidePixels, fonts);
  } catch (error) {
    if (error instanceof PdfError || error instanceof RasterError) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  }
}

function readIndexedPageText(
  document: CosDocument,
  pages: readonly (Page | BrokenPage)[],
  index: number,
  fonts: FontCache,
): PageTextGlyph[] {
  const page = pageForIndex(pages, index);
  try {
    return readPageText(document, page, IDENTITY, fonts);
  } catch (error) {
    if (error instanceof PdfError || error instanceof RasterError) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  }
}
