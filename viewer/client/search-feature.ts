import { type Viewer, whenViewerReady } from './app.ts';
import { isAbortError, needElement } from './dom.ts';
import { type PageText, PageTextStore } from './page-text-source.ts';
import { mergePageResults } from './search-results.ts';
import { createSearchResultsView } from './search-results-view.ts';
import {
  buildPageLayout,
  highlightRects,
  type SearchMatch,
  type SearchPageResult,
  searchPageWithStatus,
} from './text-layout.ts';
import { matchSnippet } from './text-snippet.ts';

const SEARCH_DELAY_MS = 180;
const MAX_RESULTS = 1000;
const MAX_QUERY_LENGTH = 200;
const EMPTY_HINT = 'Prueba con otra palabra. Las mayúsculas dan igual, pero las tildes cuentan.';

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

export function initSearch(viewer: Viewer): void {
  const input = needElement('search-input');
  const clear = needElement('search-clear');
  const navigation = needElement('search-navigation');
  const count = needElement('search-count');
  const previous = needElement('search-previous');
  const next = needElement('search-next');
  const resultsView = createSearchResultsView(
    {
      list: needElement('search-results-list'),
      hint: needElement('search-results-hint'),
      marks: needElement('rail-marks'),
    },
    (index) => {
      goToResult(index, true);
      viewer.panel.closeIfCovering();
    },
  );
  input.setAttribute('maxlength', String(MAX_QUERY_LENGTH));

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
  let marksFrame = 0;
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
    navigation.hidden = activeQuery.length === 0;
    viewer.tabs.setSearching(activeQuery.length > 0);
    resultsView.showHint('');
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
        resultsView.showHint(EMPTY_HINT);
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

  function scheduleMarks(): void {
    if (marksFrame !== 0) return;
    marksFrame = window.requestAnimationFrame(() => {
      marksFrame = 0;
      const layout = viewer.getLayout();
      const offsets = results.map(({ pageIndex, boxes }) => {
        const top = layout?.pages[pageIndex]?.top ?? 0;
        const box = boxes[0];
        if (box === undefined) return top;
        return top + (viewer.toPageCss(pageIndex, box.x, box.y + box.height)?.y ?? 0);
      });
      resultsView.placeMarks(offsets, currentIndex, layout?.contentHeight ?? 0);
    });
  }

  function goToResult(index: number, scroll: boolean): void {
    if (results.length === 0) {
      currentIndex = -1;
      updateCount();
      renderAllHighlights();
      return;
    }
    currentIndex = ((index % results.length) + results.length) % results.length;
    resultsView.select(currentIndex);
    scheduleMarks();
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
    resultsView.clear();
    currentIndex = -1;
    pageTruncated = false;
    globalTruncated = false;
    incomplete = false;
    failedPages = 0;
    activeQuery = '';
    input.value = '';
    clear.hidden = true;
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
    resultsView.clear();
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
        resultsView.append(accepted.map((match) => ({ page, ...matchSnippet(layout, match) })));
        stop = update.stop;
      }
      if (accepted.length > 0) {
        results = [...results, ...accepted];
        resultsByPage.set(page, accepted);
        renderAllHighlights();
        scheduleMarks();
      }
      if (stop) break;
      if (page % 4 === 3 || page === pageCount - 1) {
        updateCount(`Buscando… ${page + 1}/${pageCount}`);
      }
    }
    if (token !== searchToken || searchController.signal.aborted) return;
    searching = false;
    controller = undefined;
    if (results.length > 0 && currentIndex < 0) {
      goToResult(0, true);
    } else {
      updateCount();
      renderAllHighlights();
    }
  }

  function clearSearch(): void {
    input.value = '';
    clear.hidden = true;
    if (debounceTimer !== 0) window.clearTimeout(debounceTimer);
    debounceTimer = 0;
    void performSearch('');
  }

  function scheduleSearch(): void {
    const query = input.value.trim();
    clear.hidden = input.value.length === 0;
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
      input.disabled = true;
      return;
    }
    store = new PageTextStore((path, signal) => viewer.request(path, signal), documentInfo.id);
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
    scheduleMarks();
  });

  input.addEventListener('input', scheduleSearch);
  clear.addEventListener('click', () => {
    clearSearch();
    input.focus();
  });
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f') return;
    if (viewer.getDocument() === undefined) return;
    event.preventDefault();
    viewer.panel.open();
    input.focus();
    input.select();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      viewer.panel.closeIfCovering();
      viewer.getStage().focus();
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
