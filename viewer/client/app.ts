/// <reference path="./dom.d.ts" />
import type { ViewerApi } from './api.ts';
import { createDocumentOpener, validateUploadFile } from './document-open.ts';
import { DocumentSession } from './document-session.ts';
import { DocumentView } from './document-view.ts';
import { isAbortError, messageOf, needElement } from './dom.ts';
import { bindFullscreen } from './fullscreen.ts';
import { createDestinationNavigator } from './link-destination.ts';
import type { LinkDestination } from './links-model.ts';
import { createPageControl } from './page-control.ts';
import { createPanelTabs } from './panel-tabs.ts';
import { bindPaperTone } from './paper-tone.ts';
import { bindSessionLifecycle } from './session-lifecycle.ts';
import { createSidePanel } from './side-panel.ts';
import { createToast } from './toast.ts';
import { bindViewerInput } from './viewer-input.ts';
import type { Viewer } from './viewer-types.ts';
import { bindZoomMenu } from './zoom-menu.ts';

export type { PageElementInfo } from './page-view.ts';
export type { LayoutState, PageMetrics, PagePoint, Viewer } from './viewer-types.ts';

let readyViewer: Viewer | undefined;
const readyListeners: ((viewer: Viewer) => void)[] = [];

export function whenViewerReady(): Promise<Viewer> {
  if (readyViewer !== undefined) return Promise.resolve(readyViewer);
  return new Promise((resolve) => {
    readyListeners.push(resolve);
  });
}

export function startApp(api: ViewerApi): Viewer {
  const fileInput = needElement('file-input');
  const app = needElement('app');
  const reader = needElement('reader');
  const stage = needElement('stage');
  const welcome = needElement('welcome');
  const strip = needElement('page-strip');
  const zoomOut = needElement('zoom-out');
  const zoomIn = needElement('zoom-in');
  const zoomValue = needElement('zoom-value');
  const documentName = needElement('document-name');

  needElement('welcome-open').addEventListener('click', () => fileInput.click());
  needElement('open-other').addEventListener('click', () => fileInput.click());
  needElement('alert-close').addEventListener('click', () => view.showAlert(undefined));

  const session = new DocumentSession(api);
  bindSessionLifecycle(session);
  const pageControl = createPageControl(
    {
      input: needElement('page-input'),
      total: needElement('page-total'),
      previous: needElement('prev-page'),
      next: needElement('next-page'),
      stage,
    },
    (page) => view.scrollToPage(page),
  );
  const view = new DocumentView({
    session,
    stage,
    strip,
    reader,
    welcome,
    welcomeStatus: needElement('welcome-status'),
    documentName,
    showCurrentPage: (page, pageCount) => pageControl.show(page, pageCount),
    zoomValue,
    status: needElement('status'),
    alert: needElement('alert'),
    alertText: needElement('alert-text'),
  });
  const panel = createSidePanel(
    {
      reader,
      panel: needElement('panel'),
      toggle: needElement('panel-toggle'),
      close: needElement('panel-close'),
    },
    () => view.resize(),
  );

  const tabs = createPanelTabs({
    tabList: needElement('panel-tabs'),
    pagesTab: needElement('pages-tab'),
    pagesPanel: needElement('pages-panel'),
    outlineTab: needElement('outline-tab'),
    outlinePanel: needElement('outline-panel'),
    results: needElement('search-results'),
  });
  const notify = createToast(needElement('toast'));
  const toggleFullscreen = bindFullscreen(
    { button: needElement('fullscreen-toggle'), reader, stage },
    panel,
    { resize: () => view.resize(), notify },
  );

  const replaceDocument = createDocumentOpener(api);
  let generation = 0;
  let openController: AbortController | undefined;

  async function openFile(file: ViewerFile): Promise<void> {
    if (file.size === 0) {
      view.showAlert('El fichero está vacío');
      return;
    }
    try {
      validateUploadFile(file);
    } catch (error) {
      view.showAlert(messageOf(error));
      return;
    }
    const previousId = view.getDocument()?.id;
    generation += 1;
    const docGeneration = generation;
    openController?.abort();
    const controller = new AbortController();
    openController = controller;
    view.showAlert(undefined);
    view.setStatus(`Abriendo ${file.name}…`);
    let committed = false;
    try {
      await replaceDocument(previousId, file, controller.signal, (summary) => {
        if (docGeneration !== generation || controller.signal.aborted) return false;
        view.disposeDocument();
        session.setDocument(summary, file);
        view.openDocumentSummary(summary);
        committed = true;
        return true;
      });
      if (docGeneration !== generation) return;
    } catch (error) {
      if (docGeneration !== generation) return;
      if (committed) {
        if (!isAbortError(error)) view.showAlert(messageOf(error));
        return;
      }
      if (isAbortError(error)) return;
      view.showAlert(messageOf(error));
      view.setStatus('No se pudo abrir el documento');
    } finally {
      if (openController === controller) openController = undefined;
    }
  }

  const arrivalListeners = new Set<(destination: LinkDestination) => void>();
  const viewer: Viewer = {
    panel,
    tabs,
    notify,
    navigateTo(destination) {
      navigator.navigateTo(destination);
    },
    request(path, signal) {
      return session.request(path, signal);
    },
    getDocument() {
      return view.getDocument();
    },
    getLayout() {
      return view.getLayout();
    },
    getZoom() {
      return view.getZoom();
    },
    getFitMode() {
      return view.getFitMode();
    },
    getVisiblePages() {
      return view.getVisiblePages();
    },
    getCurrentPage() {
      return view.getCurrentPage();
    },
    renderPage(page, side, signal) {
      return session.renderPage(page, side, signal);
    },
    isReadingIdle() {
      return view.isReadingIdle();
    },
    whenReadingIdle() {
      return view.whenReadingIdle();
    },
    getPageMetrics(page) {
      return view.getPageMetrics(page);
    },
    getPageGeometry(page) {
      return view.getPageGeometry(page);
    },
    hasPageGeometry(page) {
      return view.hasPageGeometry(page);
    },
    getPageElement(page) {
      return view.getPageElement(page);
    },
    getStage() {
      return view.getStage();
    },
    setZoom(nextZoom, anchor) {
      view.setZoom(nextZoom, anchor);
    },
    zoomBy(factor, anchor) {
      view.setZoom(view.getZoom() * factor, anchor);
    },
    fitWidth(page) {
      view.fitWidth(page);
    },
    fitPage(page) {
      view.fitPage(page);
    },
    scrollToPage(page) {
      view.scrollToPage(page);
    },
    scrollToPagePoint(page, xPoints, yPoints, alignment) {
      view.scrollToPagePoint(page, xPoints, yPoints, alignment);
    },
    toPageCss(page, xPoints, yPoints) {
      return view.toPageCss(page, xPoints, yPoints);
    },
    fromClientPoint(clientX, clientY) {
      return view.fromClientPoint(clientX, clientY);
    },
    onArrive(listener) {
      arrivalListeners.add(listener);
      return () => arrivalListeners.delete(listener);
    },
    onDocument(listener) {
      return view.onDocument(listener);
    },
    onLayout(listener) {
      return view.onLayout(listener);
    },
    onScroll(listener) {
      return view.onScroll(listener);
    },
    onPageMounted(listener) {
      return view.onPageMounted(listener);
    },
    onPageUnmounted(listener) {
      return view.onPageUnmounted(listener);
    },
  };

  const navigator = createDestinationNavigator(viewer, (destination) => {
    panel.closeIfCovering();
    for (const listener of arrivalListeners) listener(destination);
  });
  view.onDocument(() => navigator.reset());
  view.onPageMounted(() => navigator.resume());
  view.onLayout(() => navigator.resume());

  bindViewerInput(
    { fileInput, app, stage, zoomOut, zoomIn },
    {
      openFile(file) {
        void openFile(file);
      },
      zoomBy(factor, anchor) {
        if (view.getDocument() !== undefined) view.setZoom(view.getZoom() * factor, anchor);
      },
      resetZoom() {
        if (view.getDocument() !== undefined) view.setZoom(1);
      },
      changePage(delta) {
        const documentInfo = view.getDocument();
        if (documentInfo === undefined) return;
        const target = view.getCurrentPage() + delta;
        if (target < 0 || target >= documentInfo.pageCount) return;
        view.scrollToPage(target);
      },
      toggleFullscreen() {
        if (view.getDocument() !== undefined) void toggleFullscreen();
      },
      scroll() {
        view.refreshVisible();
      },
      resize() {
        view.resize();
      },
    },
  );

  bindZoomMenu(
    { button: zoomValue, menu: needElement('zoom-menu') },
    {
      currentFit: () => view.getFitMode(),
      currentZoom: () => view.getZoom(),
      fitWidth: () => view.fitWidth(),
      fitPage: () => view.fitPage(),
      setZoom: (zoom) => view.setZoom(zoom),
    },
  );

  bindPaperTone({
    button: needElement('tone-toggle'),
    menu: needElement('tone-menu'),
    strip,
  });

  readyViewer = viewer;
  for (const listener of readyListeners.splice(0)) listener(viewer);
  return viewer;
}
