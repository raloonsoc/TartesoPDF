import { compiledKernels } from '../content/calculator-kernel-cache.ts';
import { createFontCache, type FontCache } from '../content/font-cache.ts';
import type { OutlineEntry } from '../content/outline.ts';
import type { PageLink, PageLinksResult } from '../content/page-links.ts';
import { type PageText, readPageText } from '../content/page-text.ts';
import { BudgetExhaustedError, PageBudget, type PageLimits } from '../cos/budget.ts';
import { CosDocument, type DocumentLimits } from '../cos/document.ts';
import { FileBytes, type FileReader } from '../cos/file-bytes.ts';
import { type Page, type PageTree, readPageTree } from '../cos/page-tree.ts';
import { PdfError, PdfOffsetError } from '../cos/pdf-error.ts';
import { RasterError } from '../raster/raster-error.ts';
import { computePageGeometry } from './page-geometry.ts';
import { createDocumentNavigation, type DocumentNavigation } from './document-navigation.ts';
import { type RenderPageResult, renderPage } from './render-page.ts';
import { type ParallelOptions, shareDrawing, type SharedDrawing } from './shared-drawing.ts';

export type OpenedDocument = {
  pageLinks(index: number): readonly PageLink[];
  pageLinksWithStatus(index: number): PageLinksResult;
  outline(): readonly OutlineEntry[];
  readonly pageCount: number;
  renderPage(index: number, longSidePixels: number, limits?: PageLimits): RenderPageResult;
  pageText(index: number, maxGlyphs?: number): PageText;
};

export type OpenOptions = DocumentLimits & {
  readonly page?: PageLimits;
  readonly parallel?: ParallelOptions | false;
};

export class DocumentError extends Error {
  override readonly name = 'DocumentError';
}

export class PageError extends Error {
  override readonly name = 'PageError';
}

export function readDocument(
  file: Uint8Array | FileBytes,
  options: DocumentLimits,
): { readonly document: CosDocument; readonly pages: PageTree } {
  try {
    const document = CosDocument.open(file, options);
    try {
      return { document, pages: readPageTree(document) };
    } catch (error) {
      if (!(error instanceof PdfOffsetError)) throw error;
      const rebuilt = CosDocument.openRebuilt(file, options, document.checkOpenDeadline);
      if (rebuilt === undefined) throw error;
      return { document: rebuilt, pages: readPageTree(rebuilt) };
    }
  } catch (error) {
    if (error instanceof PdfError) throw new DocumentError(error.message, { cause: error });
    throw error;
  }
}

export function openDocument(
  content: Uint8Array | FileReader,
  options: OpenOptions = {},
): OpenedDocument {
  const file =
    content instanceof Uint8Array ? FileBytes.whole(content) : FileBytes.onDemand(content);
  const { document, pages } = readDocument(file, options);
  const source: Source = { file, document, pages, options };
  let fonts = createFontCache(document);
  const navigation = createDocumentNavigation(document, pages);
  return {
    pageCount: pages.pageCount,
    renderPage(index: number, longSidePixels: number, limits?: PageLimits): RenderPageResult {
      const page = { ...options.page, ...limits };
      const paged = { ...source, options: { ...options, page } };
      const drawn = renderIndexedPage(paged, index, longSidePixels, fonts);
      if (drawn.abandoned) fonts = createFontCache(document);
      return drawn.result;
    },
    pageText(index: number, maxGlyphs?: number): PageText {
      return readIndexedPageText(document, pages, index, fonts, options.page, maxGlyphs);
    },
    pageLinks(index: number): readonly PageLink[] {
      return readIndexedPageLinks(document, pages, index, navigation, options.page).links;
    },
    pageLinksWithStatus(index: number): PageLinksResult {
      return readIndexedPageLinks(document, pages, index, navigation, options.page);
    },
    outline(): readonly OutlineEntry[] {
      return readDocumentOutline(document, navigation, options.page);
    },
  };
}

type Source = {
  readonly file: FileBytes;
  readonly document: CosDocument;
  readonly pages: PageTree;
  readonly options: OpenOptions;
};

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

type DrawnPage = {
  readonly result: RenderPageResult;
  readonly abandoned: boolean;
};

function renderIndexedPage(
  { file, document, pages, options }: Source,
  index: number,
  longSidePixels: number,
  fonts: FontCache,
): DrawnPage {
  const budget = new PageBudget(options.page);
  const start = { documentLimits: document.remainingLimits, cachedFonts: fonts.size };
  const page = pageForIndex(document, pages, index, budget);
  let shared: SharedDrawing | undefined;
  try {
    const geometry = computePageGeometry(
      page.cropBox,
      page.rotation,
      page.userUnit,
      longSidePixels,
    );
    const fromWorkers = (): RenderPageResult | undefined => {
      const drawn = shared?.result();
      if (drawn === undefined) return undefined;
      const { pixels, partial, ...report } = drawn;
      return {
        ...report,
        surface: { width: geometry.widthPixels, height: geometry.heightPixels, pixels },
        widthPoints: geometry.widthPoints,
        heightPoints: geometry.heightPoints,
        cropBox: geometry.cropBox,
        rotation: geometry.rotation,
        userUnit: geometry.userUnit,
        completion: partial ? { kind: 'partial', exhausted: 'time' } : { kind: 'complete' },
      };
    };
    if (options.parallel !== false && canShare(options)) {
      shared = shareDrawing(
        {
          file,
          pageIndex: index,
          longSidePixels,
          width: geometry.widthPixels,
          height: geometry.heightPixels,
          documentLimits: { ...documentLimitsOf(options), ...start.documentLimits },
          cachedFonts: start.cachedFonts,
          pageLimits: options.page ?? {},
          remainingMilliseconds: () => budget.remainingMilliseconds,
          redecodedBytes: () => budget.redecodedBytes,
          kernels: () => compiledKernels(document),
        },
        options.parallel ?? {},
      );
    }
    let superseded = false;
    let paintFailed = false;
    if (shared !== undefined) {
      const helpers = shared;
      if (helpers.takeOver()) {
        const drawn = fromWorkers();
        if (drawn !== undefined) return { result: drawn, abandoned: false };
      }
      budget.watch(() => {
        superseded = !paintFailed && !budget.compiling && helpers.takeOver();
        return superseded;
      });
    }
    const result = renderPage(document, page, longSidePixels, fonts, budget, {
      onPaintFailure() {
        paintFailed = true;
      },
    });
    if (!superseded) return { result, abandoned: false };
    return { result: fromWorkers() ?? result, abandoned: true };
  } catch (error) {
    if (error instanceof PdfError || error instanceof RasterError) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  } finally {
    shared?.dispose();
  }
}

function canShare({ now, page }: OpenOptions): boolean {
  return (
    now === undefined &&
    page?.now === undefined &&
    page?.maxWork === undefined &&
    page?.maxDecodedBytes === undefined
  );
}

function documentLimitsOf(options: OpenOptions): DocumentLimits {
  const { page: _page, parallel: _parallel, now: _now, ...limits } = options;
  return limits;
}

function readIndexedPageText(
  document: CosDocument,
  pages: PageTree,
  index: number,
  fonts: FontCache,
  limits: PageLimits | undefined,
  maxGlyphs?: number,
): PageText {
  const budget = new PageBudget(limits);
  const page = pageForIndex(document, pages, index, budget);
  try {
    return maxGlyphs === undefined
      ? readPageText(document, page, fonts, budget)
      : readPageText(document, page, fonts, budget, maxGlyphs);
  } catch (error) {
    if (error instanceof PdfError || error instanceof RasterError) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  }
}

function readIndexedPageLinks(
  document: CosDocument,
  pages: PageTree,
  index: number,
  navigation: DocumentNavigation,
  limits: PageLimits | undefined,
): PageLinksResult {
  const budget = new PageBudget(limits);
  const page = pageForIndex(document, pages, index, budget);
  try {
    return document.withPageBudget(budget, () => navigation.pageLinksWithStatus(page));
  } catch (error) {
    if (
      error instanceof PdfError ||
      error instanceof RasterError ||
      error instanceof BudgetExhaustedError
    ) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  }
}

function readDocumentOutline(
  document: CosDocument,
  navigation: DocumentNavigation,
  limits: PageLimits | undefined,
): readonly OutlineEntry[] {
  const budget = new PageBudget(limits);
  try {
    return document.withPageBudget(budget, () => navigation.outline());
  } catch (error) {
    if (
      error instanceof PdfError ||
      error instanceof RasterError ||
      error instanceof BudgetExhaustedError
    ) {
      throw new PageError(error.message, { cause: error });
    }
    throw error;
  }
}
