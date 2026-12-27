import { createFontCache, type FontCache } from '../content/font-cache.ts';
import { type PageText, readPageText } from '../content/page-text.ts';
import { BudgetExhaustedError, PageBudget, type PageLimits } from '../cos/budget.ts';
import { CosDocument, type DocumentLimits } from '../cos/document.ts';
import { type Page, type PageTree, readPageTree } from '../cos/page-tree.ts';
import { PdfError, PdfOffsetError } from '../cos/pdf-error.ts';
import { RasterError } from '../raster/raster-error.ts';
import { type RenderPageResult, renderPage } from './render-page.ts';

export type OpenedDocument = {
  readonly pageCount: number;
  renderPage(index: number, longSidePixels: number): RenderPageResult;
  pageText(index: number): PageText;
};

export type OpenOptions = DocumentLimits & {
  readonly page?: PageLimits;
};

export class DocumentError extends Error {
  override readonly name = 'DocumentError';
}

export class PageError extends Error {
  override readonly name = 'PageError';
}

export function openDocument(bytes: Uint8Array, options: OpenOptions = {}): OpenedDocument {
  let document: CosDocument;
  let pages: PageTree;
  try {
    document = CosDocument.open(bytes, options);
    try {
      pages = readPageTree(document);
    } catch (error) {
      if (!(error instanceof PdfOffsetError)) throw error;
      const rebuilt = CosDocument.openRebuilt(bytes, options, document.checkOpenDeadline);
      if (rebuilt === undefined) throw error;
      document = rebuilt;
      pages = readPageTree(document);
    }
  } catch (error) {
    if (error instanceof PdfError) throw new DocumentError(error.message, { cause: error });
    throw error;
  }
  const fonts = createFontCache(document);
  return {
    pageCount: pages.pageCount,
    renderPage(index: number, longSidePixels: number): RenderPageResult {
      return renderIndexedPage(document, pages, index, longSidePixels, fonts, options.page);
    },
    pageText(index: number): PageText {
      return readIndexedPageText(document, pages, index, fonts, options.page);
    },
  };
}

function pageForIndex(
  document: CosDocument,
  pages: PageTree,
  index: number,
  budget: PageBudget,
): Page {
  const page = readWithinBudget(document, pages, index, budget);
  if (page === undefined) {
    throw new PageError(`La página ${index + 1} no existe; el documento tiene ${pages.pageCount}`);
  }
  if (page.kind === 'broken') {
    throw new PageError(page.error.message, { cause: page.error });
  }
  return page;
}

function readWithinBudget(
  document: CosDocument,
  pages: PageTree,
  index: number,
  budget: PageBudget,
): ReturnType<PageTree['page']> {
  try {
    const page = document.withPageBudget(budget, () => pages.page(index));
    budget.checkDeadline();
    return page;
  } catch (error) {
    if (error instanceof BudgetExhaustedError) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  }
}

function renderIndexedPage(
  document: CosDocument,
  pages: PageTree,
  index: number,
  longSidePixels: number,
  fonts: FontCache,
  limits: PageLimits | undefined,
): RenderPageResult {
  const budget = new PageBudget(limits);
  const page = pageForIndex(document, pages, index, budget);
  try {
    return renderPage(document, page, longSidePixels, fonts, budget);
  } catch (error) {
    if (error instanceof PdfError || error instanceof RasterError) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  }
}

function readIndexedPageText(
  document: CosDocument,
  pages: PageTree,
  index: number,
  fonts: FontCache,
  limits: PageLimits | undefined,
): PageText {
  const budget = new PageBudget(limits);
  const page = pageForIndex(document, pages, index, budget);
  try {
    return readPageText(document, page, fonts, budget);
  } catch (error) {
    if (error instanceof PdfError || error instanceof RasterError) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  }
}
