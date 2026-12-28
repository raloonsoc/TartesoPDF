/// <reference path="./dom.d.ts" />
import type { ViewerApi } from './api.ts';
import { createDocumentOpener, validateUploadFile } from './document-open.ts';
import { DocumentSession } from './document-session.ts';
import { DocumentView } from './document-view.ts';
import { isAbortError, messageOf, needElement } from './dom.ts';
import { bindSessionLifecycle } from './session-lifecycle.ts';
import { bindViewerInput } from './viewer-input.ts';
import type { Viewer } from './viewer-types.ts';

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
  const dropzone = needElement('dropzone');
  const stage = needElement('stage');
  const welcome = needElement('welcome');
  const strip = needElement('page-strip');
  const zoomControls = needElement('zoom-controls');
  const zoomOut = needElement('zoom-out');
  const zoomIn = needElement('zoom-in');
  const zoomValue = needElement('zoom-value');
  const zoomFit = needElement('zoom-fit');
  const pageControls = needElement('page-controls');
  const prevPage = needElement('prev-page');
  const nextPage = needElement('next-page');
  const pageInfo = needElement('page-info');
  const documentName = needElement('document-name');
  const status = needElement('status');
  const alert = needElement('alert');

  const session = new DocumentSession(api);
  bindSessionLifecycle(session);
  const view = new DocumentView({
    session,
    stage,
    strip,
    zoomControls,
    pageControls,
    welcome,
    documentName,
    pageInfo,
    prevPage,
    nextPage,
    zoomValue,
    status,
    alert,
  });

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
      if (view.getDocument() === undefined) {
        documentName.textContent = 'Ningún documento abierto';
        welcome.hidden = false;
      }
    } finally {
      if (openController === controller) openController = undefined;
    }
  }

  const viewer: Viewer = {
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
    getVisiblePages() {
      return view.getVisiblePages();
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
    onDocument(listener) {
      return view.onDocument(listener);
    },
    onLayout(listener) {
      return view.onLayout(listener);
    },
    onPageMounted(listener) {
      return view.onPageMounted(listener);
    },
    onPageUnmounted(listener) {
      return view.onPageUnmounted(listener);
    },
  };

  bindViewerInput(
    { fileInput, dropzone, stage, prevPage, nextPage, zoomOut, zoomIn, zoomValue, zoomFit },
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
      fitWidth() {
        view.fitWidth();
      },
      scroll() {
        view.refreshVisible();
      },
      resize() {
        view.resize();
      },
    },
  );

  readyViewer = viewer;
  for (const listener of readyListeners.splice(0)) listener(viewer);
  return viewer;
}
