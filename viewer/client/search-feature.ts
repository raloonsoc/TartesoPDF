import { type Viewer, whenViewerReady } from './app.ts';
import { type PageText, PageTextStore } from './page-text-source.ts';
import { mergePageResults } from './search-results.ts';
import {
  buildPageLayout,
  highlightRects,
  type SearchMatch,
  type SearchPageResult,
  searchPageWithStatus,
} from './text-layout.ts';

const SEARCH_DELAY_MS = 180;
const MAX_RESULTS = 1000;
const MAX_QUERY_LENGTH = 200;

type SearchPageUpdate = {
  readonly accepted: readonly SearchMatch[];
  readonly pageTruncated: boolean;
  readonly globalTruncated: boolean;
  readonly stop: boolean;
};

export function mergeSearchPageResults(
  existingResults: readonly SearchMatch[],
  pageResult: SearchPageResult,
  maxResults: number,
  earlierPageTruncated = false,
): SearchPageUpdate {
  const merged = mergePageResults(existingResults.length, pageResult.matches, maxResults);
  const totalAfter = existingResults.length + merged.accepted.length;
  const pageTruncated = earlierPageTruncated || pageResult.truncated;
  const globalTruncated = merged.truncated || (pageTruncated && totalAfter >= maxResults);
  return {
    accepted: merged.accepted,
    pageTruncated,
    globalTruncated,
    stop: globalTruncated,
  };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function installStyles(): void {
  const link = document.createElement('link');
  link.setAttribute('rel', 'stylesheet');
  link.setAttribute('href', '/styles/search.css');
  document.body.appendChild(link);
}

function initSearch(viewer: Viewer): void {
  installStyles();
  const toolbar = document.querySelector('.toolbar');
  if (toolbar === null) return;

  const group = document.createElement('div');
  group.className = 'search-group';
  group.setAttribute('role', 'search');
  const input = document.createElement('input');
  input.className = 'search-input';
  input.setAttribute('type', 'search');
  input.setAttribute('placeholder', 'Buscar en el documento');
  input.setAttribute('aria-label', 'Buscar en el documento');
  input.setAttribute('maxlength', String(MAX_QUERY_LENGTH));
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('spellcheck', 'false');
  const count = document.createElement('span');
  count.className = 'search-count';
  count.setAttribute('aria-live', 'polite');
  const previous = document.createElement('button');
  previous.className = 'search-button';
  previous.setAttribute('type', 'button');
  previous.setAttribute('aria-label', 'Resultado anterior');
  previous.setAttribute('title', 'Resultado anterior (Mayús+Intro)');
  previous.textContent = '↑';
  const next = document.createElement('button');
  next.className = 'search-button';
  next.setAttribute('type', 'button');
  next.setAttribute('aria-label', 'Resultado siguiente');
  next.setAttribute('title', 'Resultado siguiente (Intro)');
  next.textContent = '↓';
  group.append(input, count, previous, next);
  toolbar.appendChild(group);
  group.hidden = true;

  let store: PageTextStore | undefined;
  let debounceTimer = 0;
  let controller: AbortController | undefined;
  let searchToken = 0;
  let results: readonly SearchMatch[] = [];
  let resultsByPage = new Map<number, readonly SearchMatch[]>();
  let currentIndex = -1;
  let searching = false;
  let pageTruncated = false;
  let globalTruncated = false;
  let incomplete = false;
  let failedPages = 0;
  let activeQuery = '';
  const mountedPages = new Set<number>();

  function incompleteTitle(): string {
    const parts: string[] = [];
    if (pageTruncated) parts.push('Se muestran como máximo 500 coincidencias por página');
    if (globalTruncated) parts.push('Se muestran como máximo 1000 coincidencias en total');
    if (incomplete) parts.push('Algunas páginas tienen texto incompleto o truncado');
    if (failedPages > 0) parts.push(`${failedPages} páginas sin texto legible`);
    return parts.join(' · ');
  }

  function updateCount(searchingText?: string): void {
    if (searchingText !== undefined) {
      count.textContent = searchingText;
      count.title = '';
      previous.disabled = true;
      next.disabled = true;
      return;
    }
    if (activeQuery.length === 0) {
      count.textContent = '';
      count.title = '';
    } else if (searching) {
      count.textContent = 'Buscando…';
      count.title = '';
    } else if (results.length === 0) {
      if (failedPages > 0) {
        count.textContent = 'Sin texto legible';
      } else if (incomplete) {
        count.textContent = 'Búsqueda incompleta';
      } else {
        count.textContent = 'Sin resultados';
      }
      count.title = incompleteTitle();
    } else {
      count.textContent = `${currentIndex + 1} de ${results.length}${pageTruncated || globalTruncated || incomplete ? '+' : ''}`;
      count.title = incompleteTitle();
    }
    const disabled = results.length <= 1;
    previous.disabled = disabled;
    next.disabled = disabled;
  }

  function renderPageHighlights(info: {
    readonly page: number;
    readonly overlay: ViewerElement;
  }): void {
    let layer = info.overlay.querySelector('.search-highlights');
    if (layer === null) {
      layer = document.createElement('div');
      layer.className = 'search-highlights';
      info.overlay.appendChild(layer);
    }
    layer.textContent = '';
    const matches = resultsByPage.get(info.page);
    if (matches === undefined || matches.length === 0) {
      layer.hidden = true;
      return;
    }
    layer.hidden = false;
    const geometry = viewer.getPageGeometry(info.page);
    const currentMatch = currentIndex >= 0 ? results[currentIndex] : undefined;
    for (const match of matches) {
      const isCurrent = match === currentMatch;
      for (const rect of highlightRects(geometry, match.boxes)) {
        const hit = document.createElement('div');
        hit.className = isCurrent ? 'search-hit is-current' : 'search-hit';
        const left = rect.left * 100;
        const top = rect.top * 100;
        const width = (rect.right - rect.left) * 100;
        const height = (rect.bottom - rect.top) * 100;
        hit.style.setProperty('left', `${left}%`);
        hit.style.setProperty('top', `${top}%`);
        hit.style.setProperty('width', `${Math.max(width, 0)}%`);
        hit.style.setProperty('height', `${Math.max(height, 0)}%`);
        layer.appendChild(hit);
      }
    }
  }

  function renderAllHighlights(): void {
    for (const page of mountedPages) {
      const info = viewer.getPageElement(page);
      if (info !== undefined) renderPageHighlights(info);
    }
  }

  function goToResult(index: number, scroll: boolean): void {
    if (results.length === 0) {
      currentIndex = -1;
      updateCount();
      renderAllHighlights();
      return;
    }
    currentIndex = ((index % results.length) + results.length) % results.length;
    updateCount();
    renderAllHighlights();
    const match = results[currentIndex];
    if (!scroll || match === undefined) return;
    const box = match.boxes[0];
    if (box !== undefined) {
      viewer.scrollToPagePoint(match.pageIndex, box.x + box.width / 2, box.y + box.height / 2);
    } else {
      viewer.scrollToPage(match.pageIndex);
    }
  }

  function cancelSearch(): void {
    searchToken += 1;
    if (debounceTimer !== 0) {
      window.clearTimeout(debounceTimer);
      debounceTimer = 0;
    }
    controller?.abort();
    controller = undefined;
    searching = false;
  }

  function resetSearch(): void {
    cancelSearch();
    results = [];
    resultsByPage = new Map<number, readonly SearchMatch[]>();
    currentIndex = -1;
    pageTruncated = false;
    globalTruncated = false;
    incomplete = false;
    failedPages = 0;
    activeQuery = '';
    input.value = '';
    updateCount();
    renderAllHighlights();
  }

  async function performSearch(rawQuery: string): Promise<void> {
    cancelSearch();
    const token = searchToken;
    const searchController = new AbortController();
    controller = searchController;
    activeQuery = rawQuery;
    results = [];
    resultsByPage = new Map<number, readonly SearchMatch[]>();
    currentIndex = -1;
    pageTruncated = false;
    globalTruncated = false;
    incomplete = false;
    failedPages = 0;
    searching = true;
    renderAllHighlights();
    const documentInfo = viewer.getDocument();
    if (
      rawQuery.length === 0 ||
      documentInfo === undefined ||
      store === undefined ||
      searchController.signal.aborted
    ) {
      searching = false;
      updateCount();
      return;
    }
    const pageCount = documentInfo.pageCount;
    updateCount(`Buscando… 0/${pageCount}`);
    for (let page = 0; page < pageCount; page += 1) {
      if (token !== searchToken || searchController.signal.aborted) return;
      let text: PageText;
      try {
        text = await store.getPage(page, searchController.signal);
      } catch (error) {
        if (isAbortError(error) || token !== searchToken || searchController.signal.aborted) return;
        failedPages += 1;
        updateCount(`Buscando… ${page + 1}/${pageCount}`);
        continue;
      }
      if (token !== searchToken || searchController.signal.aborted) return;
      if (text.truncated || text.completion === 'partial') incomplete = true;
      const accepted: SearchMatch[] = [];
      let stop = false;
      if (text.glyphs.length > 0) {
        const layout = buildPageLayout(text.glyphs);
        if (layout.truncated) incomplete = true;
        const pageResult = searchPageWithStatus(layout, rawQuery, page);
        const update = mergeSearchPageResults(results, pageResult, MAX_RESULTS, pageTruncated);
        if (update.pageTruncated) pageTruncated = true;
        if (update.globalTruncated) globalTruncated = true;
        for (const match of update.accepted) accepted.push(match);
        stop = update.stop;
      }
      if (accepted.length > 0) {
        results = [...results, ...accepted];
        resultsByPage.set(page, accepted);
        renderAllHighlights();
      }
      if (stop) break;
      if (page % 4 === 3 || page === pageCount - 1) {
        updateCount(`Buscando… ${page + 1}/${pageCount}`);
      }
    }
    if (token !== searchToken || searchController.signal.aborted) return;
    searching = false;
    controller = undefined;
    if (results.length > 0) {
      goToResult(0, true);
    } else {
      updateCount();
      renderAllHighlights();
    }
  }

  function scheduleSearch(): void {
    const query = input.value.trim();
    if (debounceTimer !== 0) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      debounceTimer = 0;
      void performSearch(query);
    }, SEARCH_DELAY_MS);
  }

  function handleDocument(documentInfo: { readonly id: string } | undefined): void {
    resetSearch();
    if (documentInfo === undefined) {
      store?.clear();
      store = undefined;
      group.hidden = true;
      input.disabled = true;
      return;
    }
    store = new PageTextStore((path, signal) => viewer.request(path, signal), documentInfo.id);
    group.hidden = false;
    input.disabled = false;
  }

  viewer.onDocument(handleDocument);
  viewer.onPageMounted((info) => {
    mountedPages.add(info.page);
    renderPageHighlights(info);
  });
  viewer.onPageUnmounted((page) => {
    mountedPages.delete(page);
  });
  viewer.onLayout(() => {
    renderAllHighlights();
  });

  input.addEventListener('input', scheduleSearch);
  input.addEventListener('search', scheduleSearch);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      input.value = '';
      input.blur();
      void performSearch('');
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (results.length === 0) return;
      const delta = event.shiftKey ? -1 : 1;
      goToResult(currentIndex + delta, true);
    }
  });
  previous.addEventListener('click', () => {
    goToResult(currentIndex - 1, true);
  });
  next.addEventListener('click', () => {
    goToResult(currentIndex + 1, true);
  });

  updateCount();
  handleDocument(viewer.getDocument());
}

void whenViewerReady().then((viewer) => {
  initSearch(viewer);
});
