import { whenViewerReady, type PageElementInfo, type Viewer } from './app.ts';
import { PageTextStore } from './page-text-source.ts';
import {
  normalizeSelection,
  pointToSelectionPoint,
  selectionAnchorAt,
  selectionBoxes,
  selectionDisplayRects,
  selectionText,
  type SelectionPoint,
  type SelectionRange,
  wordSelectionAt,
} from './selection.ts';
import { buildSelectionLayout, type PageLayout } from './text-layout.ts';

const MAX_LAYOUTS = 64;
const MAX_LAYOUT_GLYPHS = 50_000;
const COPY_FEEDBACK_MS = 1600;

type DragState = {
  readonly pointerId: number;
  readonly page: number;
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  lastY: number;
  anchor: SelectionPoint | undefined;
};

function installStyles(): void {
  const link = document.createElement('link');
  link.setAttribute('rel', 'stylesheet');
  link.setAttribute('href', '/styles/selection.css');
  document.body.appendChild(link);
}

function initSelection(viewer: Viewer): void {
  installStyles();
  const bar = document.createElement('div');
  bar.className = 'selection-bar';
  bar.hidden = true;
  const information = document.createElement('span');
  information.className = 'selection-bar-info';
  const copyButton = document.createElement('button');
  copyButton.className = 'selection-copy';
  copyButton.setAttribute('type', 'button');
  copyButton.textContent = 'Copiar';
  const hint = document.createElement('span');
  hint.className = 'selection-bar-hint';
  hint.textContent = 'Ctrl+C · Selección limitada a una página';
  bar.append(information, copyButton, hint);
  document.body.appendChild(bar);

  let store: PageTextStore | undefined;
  let activeDocumentId = '';
  let documentGeneration = 0;
  const layouts = new Map<number, PageLayout>();
  let layoutGlyphCount = 0;
  let activeLayout: PageLayout | undefined;
  let activeLayoutPage: number | undefined;
  const pendingLayouts = new Map<number, Promise<PageLayout | undefined>>();
  const mountedPages = new Set<number>();
  let selection: SelectionRange | undefined;
  let selectionPage: number | undefined;
  let selectedText = '';
  let drag: DragState | undefined;
  let dragFrame = 0;
  let interactionToken = 0;
  let feedbackTimer = 0;

  function hideBar(): void {
    bar.hidden = true;
    information.textContent = '';
  }

  function storeLayout(page: number, layout: PageLayout): void {
    const existing = layouts.get(page);
    if (existing !== undefined) {
      layoutGlyphCount -= existing.glyphs.length;
      layouts.delete(page);
    }
    const count = layout.glyphs.length;
    if (count > MAX_LAYOUT_GLYPHS) return;
    layouts.set(page, layout);
    layoutGlyphCount += count;
    while (layouts.size > MAX_LAYOUTS || layoutGlyphCount > MAX_LAYOUT_GLYPHS) {
      const oldest = layouts.keys().next();
      if (oldest.done === true) break;
      const removed = layouts.get(oldest.value);
      if (removed !== undefined) layoutGlyphCount -= removed.glyphs.length;
      layouts.delete(oldest.value);
    }
  }

  function ensureLayout(page: number): Promise<PageLayout | undefined> {
    const cached = layouts.get(page);
    if (cached !== undefined) {
      layouts.delete(page);
      layouts.set(page, cached);
      return Promise.resolve(cached);
    }
    if (store === undefined) return Promise.resolve(undefined);
    const pending = pendingLayouts.get(page);
    if (pending !== undefined) return pending;
    const documentId = activeDocumentId;
    const generation = documentGeneration;
    const currentStore = store;
    const holder: { promise?: Promise<PageLayout | undefined> } = {};
    const promise = currentStore
      .getPage(page)
      .then((text) => {
        if (activeDocumentId !== documentId || generation !== documentGeneration) {
          return undefined;
        }
        const layout = buildSelectionLayout(text.glyphs);
        storeLayout(page, layout);
        return layout;
      })
      .catch(() => {
        if (activeDocumentId === documentId && generation === documentGeneration) {
          information.textContent = 'No se pudo leer el texto de esta página';
          bar.hidden = false;
        }
        return undefined;
      })
      .finally(() => {
        if (pendingLayouts.get(page) === holder.promise) pendingLayouts.delete(page);
      });
    holder.promise = promise;
    pendingLayouts.set(page, promise);
    return promise;
  }

  function renderPageSelection(page: number): void {
    const info = viewer.getPageElement(page);
    if (info === undefined) return;
    let layer = info.overlay.querySelector('.selection-highlights');
    if (selection === undefined || selectionPage !== page) {
      if (layer !== null) {
        layer.textContent = '';
        layer.hidden = true;
      }
      return;
    }
    const layout = layouts.get(page) ?? (activeLayoutPage === page ? activeLayout : undefined);
    if (layout === undefined) return;
    const boxes = selectionBoxes(layout, selection);
    if (boxes.length === 0) {
      if (layer !== null) {
        layer.textContent = '';
        layer.hidden = true;
      }
      return;
    }
    if (layer === null) {
      layer = document.createElement('div');
      layer.className = 'selection-highlights';
      info.overlay.appendChild(layer);
    }
    layer.textContent = '';
    layer.hidden = false;
    const geometry = viewer.getPageGeometry(page);
    for (const rect of selectionDisplayRects(geometry, layout, selection, boxes)) {
      const highlight = document.createElement('div');
      highlight.className = 'selection-box';
      const left = rect.left * 100;
      const top = rect.top * 100;
      const width = (rect.right - rect.left) * 100;
      const height = (rect.bottom - rect.top) * 100;
      highlight.style.setProperty('left', `${left}%`);
      highlight.style.setProperty('top', `${top}%`);
      highlight.style.setProperty('width', `${Math.max(width, 0)}%`);
      highlight.style.setProperty('height', `${Math.max(height, 0)}%`);
      layer.appendChild(highlight);
    }
  }

  function renderAllSelection(): void {
    for (const page of mountedPages) renderPageSelection(page);
  }

  function refreshBar(): void {
    if (selection === undefined || selectionPage === undefined || selectedText.length === 0) {
      hideBar();
      return;
    }
    information.textContent =
      selectedText.length === 1
        ? '1 carácter seleccionado'
        : `${selectedText.length} caracteres seleccionados`;
    bar.hidden = false;
  }

  function setSelection(page: number, range: SelectionRange, layout: PageLayout): void {
    selection = range;
    selectionPage = page;
    activeLayout = layout;
    activeLayoutPage = page;
    selectedText = selectionText(layout, range);
  }

  function cancelDragFrame(): void {
    if (dragFrame === 0) return;
    window.cancelAnimationFrame(dragFrame);
    dragFrame = 0;
  }

  function layoutForDrag(page: number): PageLayout | undefined {
    if (activeLayoutPage === page && activeLayout !== undefined) return activeLayout;
    return layouts.get(page);
  }

  function clearSelection(): void {
    cancelDragFrame();
    selection = undefined;
    selectionPage = undefined;
    activeLayout = undefined;
    activeLayoutPage = undefined;
    selectedText = '';
    if (feedbackTimer !== 0) {
      window.clearTimeout(feedbackTimer);
      feedbackTimer = 0;
    }
    hideBar();
    renderAllSelection();
  }

  function applyDrag(current: DragState, layout: PageLayout): void {
    if (current.anchor === undefined) {
      current.anchor = selectionAnchorAt(layout, current.page, current.startX, current.startY);
    }
    if (current.anchor === undefined) return;
    const focus = pointToSelectionPoint(layout, current.page, current.lastX, current.lastY);
    if (focus === undefined) return;
    setSelection(current.page, normalizeSelection(current.anchor, focus), layout);
    renderAllSelection();
  }

  function hasCopyableText(): boolean {
    return selection !== undefined && selectionPage !== undefined && selectedText.length > 0;
  }

  async function copySelection(): Promise<void> {
    if (selection === undefined || selectionPage === undefined) return;
    const text = selectedText;
    if (text.length === 0) return;
    try {
      const clipboard = navigator.clipboard;
      if (clipboard === undefined) throw new Error('El navegador no permite copiar');
      await clipboard.writeText(text);
      information.textContent = 'Copiado al portapapeles';
    } catch (error) {
      information.textContent =
        error instanceof Error && error.message.length > 0 ? error.message : 'No se pudo copiar';
    }
    bar.hidden = false;
    if (feedbackTimer !== 0) window.clearTimeout(feedbackTimer);
    feedbackTimer = window.setTimeout(() => {
      feedbackTimer = 0;
      refreshBar();
    }, COPY_FEEDBACK_MS);
  }

  function isControl(event: { readonly target: ViewerElement | null }): boolean {
    const target = event.target;
    if (target === null) return false;
    return target.closest('input, textarea, select, button, a, .link-hotspot') !== null;
  }

  function startSelectionAt(page: number): void {
    const token = ++interactionToken;
    selection = undefined;
    selectionPage = page;
    activeLayout = undefined;
    activeLayoutPage = undefined;
    selectedText = '';
    renderAllSelection();
    hideBar();
    void ensureLayout(page).then((layout) => {
      if (layout === undefined || token !== interactionToken) return;
      if (drag === undefined || drag.page !== page || drag.anchor !== undefined) return;
      activeLayout = layout;
      activeLayoutPage = page;
      applyDrag(drag, layout);
    });
  }

  const stage = viewer.getStage();

  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || isControl(event)) return;
    const point = viewer.fromClientPoint(event.clientX, event.clientY);
    if (point === undefined) {
      clearSelection();
      return;
    }
    event.preventDefault();
    cancelDragFrame();
    drag = {
      pointerId: event.pointerId,
      page: point.page,
      startX: point.xPoints,
      startY: point.yPoints,
      lastX: point.xPoints,
      lastY: point.yPoints,
      anchor: undefined,
    };
    startSelectionAt(point.page);
  });

  window.addEventListener('pointermove', (event) => {
    if (drag === undefined || event.pointerId !== drag.pointerId) return;
    const point = viewer.fromClientPoint(event.clientX, event.clientY);
    if (point !== undefined && point.page === drag.page) {
      drag.lastX = point.xPoints;
      drag.lastY = point.yPoints;
    }
    if (dragFrame !== 0) return;
    const current = drag;
    dragFrame = window.requestAnimationFrame(() => {
      dragFrame = 0;
      if (drag !== current) return;
      const layout = layoutForDrag(current.page);
      if (layout !== undefined) applyDrag(current, layout);
    });
  });

  window.addEventListener('pointerup', (event) => {
    if (drag === undefined || event.pointerId !== drag.pointerId) return;
    cancelDragFrame();
    const finished = drag;
    const point = viewer.fromClientPoint(event.clientX, event.clientY);
    if (point !== undefined && point.page === finished.page) {
      finished.lastX = point.xPoints;
      finished.lastY = point.yPoints;
    }
    drag = undefined;
    const layout =
      layouts.get(finished.page) ?? (activeLayoutPage === finished.page ? activeLayout : undefined);
    if (layout !== undefined) {
      applyDrag(finished, layout);
      refreshBar();
      return;
    }
    const token = interactionToken;
    void ensureLayout(finished.page).then((loaded) => {
      if (loaded === undefined || token !== interactionToken) return;
      activeLayout = loaded;
      activeLayoutPage = finished.page;
      applyDrag(finished, loaded);
      refreshBar();
    });
  });

  stage.addEventListener('dblclick', (event) => {
    if (isControl(event)) return;
    const point = viewer.fromClientPoint(event.clientX, event.clientY);
    if (point === undefined) return;
    event.preventDefault();
    const token = ++interactionToken;
    const chooseWord = (layout: PageLayout | undefined): void => {
      if (layout === undefined || token !== interactionToken) return;
      const range = wordSelectionAt(layout, point.page, point.xPoints, point.yPoints);
      if (range === undefined) {
        selection = undefined;
        selectionPage = undefined;
        activeLayout = undefined;
        activeLayoutPage = undefined;
        selectedText = '';
        hideBar();
        renderAllSelection();
        return;
      }
      setSelection(point.page, range, layout);
      renderAllSelection();
      refreshBar();
    };
    const layout =
      layouts.get(point.page) ?? (activeLayoutPage === point.page ? activeLayout : undefined);
    if (layout !== undefined) {
      chooseWord(layout);
      return;
    }
    void ensureLayout(point.page).then(chooseWord);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && selection !== undefined) {
      clearSelection();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
      const target = event.target;
      if (target?.closest('input, textarea, select')) return;
      if (!hasCopyableText()) return;
      event.preventDefault();
      void copySelection();
    }
  });

  copyButton.addEventListener('click', () => {
    void copySelection();
  });

  function handleDocument(documentInfo: { readonly id: string } | undefined): void {
    cancelDragFrame();
    drag = undefined;
    interactionToken += 1;
    documentGeneration += 1;
    selection = undefined;
    selectionPage = undefined;
    activeLayout = undefined;
    activeLayoutPage = undefined;
    selectedText = '';
    layouts.clear();
    layoutGlyphCount = 0;
    pendingLayouts.clear();
    store?.clear();
    store = undefined;
    activeDocumentId = '';
    hideBar();
    renderAllSelection();
    if (documentInfo === undefined) return;
    activeDocumentId = documentInfo.id;
    store = new PageTextStore((path, signal) => viewer.request(path, signal), documentInfo.id);
  }

  viewer.onDocument(handleDocument);
  viewer.onPageMounted((info: PageElementInfo) => {
    mountedPages.add(info.page);
    renderPageSelection(info.page);
  });
  viewer.onPageUnmounted((page) => {
    mountedPages.delete(page);
  });
  viewer.onLayout(() => {
    renderAllSelection();
  });

  hideBar();
  handleDocument(viewer.getDocument());
}

void whenViewerReady().then((viewer) => {
  initSelection(viewer);
});
