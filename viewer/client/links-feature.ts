import { type Viewer, whenViewerReady } from './app.ts';
import { needElement } from './dom.ts';
import {
  activateLink,
  type LinkDestination,
  type LinkEffects,
  type LinkPoint,
  type LinkTarget,
  linkDisplayRect,
  openExternalUrl,
  type PageLinksPayload,
  parseOutlinePayload,
  parsePageLinksPayload,
  planLinkAction,
} from './links-model.ts';
import { createOutlineView } from './outline-view.ts';
import { displayPointToPage, type PageGeometry, pagePointToDisplay } from './page-geometry.ts';

const MAX_PAGE_LINKS = 64;
const TOAST_DURATION_MS = 2800;
const DESTINATION_MARGIN = 24;
const CURRENT_SECTION_MARGIN = 24;

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

async function responseError(response: Response): Promise<Error> {
  let message = `El servidor respondió con ${response.status}`;
  try {
    const body: unknown = await response.json();
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof body.error === 'string' &&
      body.error.length > 0
    ) {
      message = body.error;
    }
  } catch {
    return new Error(message);
  }
  return new Error(message);
}

type DestinationStage = {
  readonly clientHeight: number;
  readonly clientWidth: number;
  scrollLeft: number;
  scrollTop: number;
};

export type DestinationViewer = Pick<
  Viewer,
  | 'fitPage'
  | 'fitWidth'
  | 'getPageGeometry'
  | 'getPageMetrics'
  | 'getZoom'
  | 'scrollToPage'
  | 'scrollToPagePoint'
  | 'setZoom'
> & {
  readonly getStage: () => DestinationStage;
};

function isFitDestination(destination: LinkDestination): boolean {
  return (
    destination.kind === undefined &&
    destination.left === undefined &&
    destination.top === undefined &&
    destination.zoom === undefined &&
    destination.right === undefined &&
    destination.bottom === undefined
  );
}

function fitDestinationHeight(viewer: DestinationViewer, destination: LinkDestination): void {
  const metrics = viewer.getPageMetrics(destination.pageIndex);
  if (metrics === undefined) return;
  const zoom = viewer.getZoom();
  if (zoom <= 0 || metrics.height <= 0) return;
  const stage = viewer.getStage();
  const available = Math.max(64, stage.clientHeight - DESTINATION_MARGIN * 2);
  const pageHeightAtZoom = metrics.height / zoom;
  if (pageHeightAtZoom <= 0) return;
  viewer.setZoom(available / pageHeightAtZoom);
}

function fitDestinationRect(viewer: DestinationViewer, destination: LinkDestination): void {
  if (
    destination.left === undefined ||
    destination.bottom === undefined ||
    destination.right === undefined ||
    destination.top === undefined
  ) {
    return;
  }
  if (!(destination.right > destination.left) || !(destination.top > destination.bottom)) return;
  const metrics = viewer.getPageMetrics(destination.pageIndex);
  if (metrics === undefined) return;
  const zoom = viewer.getZoom();
  if (zoom <= 0 || metrics.width <= 0 || metrics.height <= 0) return;
  const geometry = viewer.getPageGeometry(destination.pageIndex);
  const display = linkDisplayRect(geometry, {
    left: destination.left,
    bottom: destination.bottom,
    right: destination.right,
    top: destination.top,
  });
  const fractionWidth = display.right - display.left;
  const fractionHeight = display.bottom - display.top;
  if (!(fractionWidth > 0) || !(fractionHeight > 0)) return;
  const stage = viewer.getStage();
  const availableWidth = Math.max(64, stage.clientWidth - DESTINATION_MARGIN * 2);
  const availableHeight = Math.max(64, stage.clientHeight - DESTINATION_MARGIN * 2);
  const pageWidthAtZoom = metrics.width / zoom;
  const pageHeightAtZoom = metrics.height / zoom;
  const targetZoom = Math.min(
    availableWidth / (pageWidthAtZoom * fractionWidth),
    availableHeight / (pageHeightAtZoom * fractionHeight),
  );
  viewer.setZoom(targetZoom);
}

function scrollToRectTopLeft(viewer: DestinationViewer, destination: LinkDestination): boolean {
  if (
    destination.left === undefined ||
    destination.bottom === undefined ||
    destination.right === undefined ||
    destination.top === undefined ||
    !(destination.right > destination.left) ||
    !(destination.top > destination.bottom)
  ) {
    return false;
  }
  const geometry = viewer.getPageGeometry(destination.pageIndex);
  const display = linkDisplayRect(geometry, {
    left: destination.left,
    bottom: destination.bottom,
    right: destination.right,
    top: destination.top,
  });
  const point = displayPointToPage(geometry, display.left, display.top);
  viewer.scrollToPagePoint(destination.pageIndex, point.x, point.y, 'top-left');
  return true;
}

export function applyLinkDestination(
  viewer: DestinationViewer,
  destination: LinkDestination,
): void {
  const page = destination.pageIndex;
  const cropBox = viewer.getPageGeometry(page).cropBox;
  if (destination.kind === 'FitR') {
    fitDestinationRect(viewer, destination);
    if (!scrollToRectTopLeft(viewer, destination)) {
      if (destination.left !== undefined || destination.top !== undefined) {
        const x = destination.left ?? cropBox.left;
        const y = destination.top ?? cropBox.top;
        viewer.scrollToPagePoint(page, x, y, 'top-left');
      } else {
        viewer.scrollToPage(page);
      }
    }
  } else if (destination.kind === 'FitH') {
    viewer.fitWidth(page);
    viewer.scrollToPagePoint(page, cropBox.left, destination.top ?? cropBox.top, 'top-left');
  } else if (destination.kind === 'FitV') {
    fitDestinationHeight(viewer, destination);
    viewer.scrollToPagePoint(page, destination.left ?? cropBox.left, cropBox.top, 'top-left');
  } else if (isFitDestination(destination)) {
    viewer.fitPage(page);
    viewer.scrollToPage(page);
  } else {
    const stage = viewer.getStage();
    const currentLeft = stage.scrollLeft;
    if (destination.zoom !== undefined && destination.zoom > 0) {
      viewer.setZoom(destination.zoom);
    }
    if (destination.left !== undefined || destination.top !== undefined) {
      const x = destination.left ?? cropBox.left;
      const y = destination.top ?? cropBox.top;
      viewer.scrollToPagePoint(page, x, y, 'top-left');
    } else {
      viewer.scrollToPage(page);
    }
    if (destination.left === undefined) stage.scrollLeft = currentLeft;
  }
}

function initLinks(viewer: Viewer): void {
  const reading = needElement('reading');
  const outlineView = createOutlineView(
    { nav: needElement('outline-nav'), status: needElement('outline-status') },
    navigateTo,
  );

  const backdrop = document.createElement('div');
  backdrop.className = 'link-dialog-backdrop';
  backdrop.hidden = true;
  const dialog = document.createElement('div');
  dialog.className = 'link-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'link-dialog-title');
  const dialogTitle = document.createElement('h2');
  dialogTitle.setAttribute('id', 'link-dialog-title');
  dialogTitle.textContent = 'Abrir enlace externo';
  const dialogText = document.createElement('p');
  dialogText.className = 'link-dialog-text';
  dialogText.textContent =
    'Vas a salir de TartesoPDF para abrir esta dirección en una pestaña nueva:';
  const dialogUrl = document.createElement('p');
  dialogUrl.className = 'link-dialog-url';
  const dialogActions = document.createElement('div');
  dialogActions.className = 'link-dialog-actions';
  const cancelButton = document.createElement('button');
  cancelButton.setAttribute('type', 'button');
  cancelButton.className = 'button';
  cancelButton.textContent = 'Cancelar';
  const openButton = document.createElement('button');
  openButton.setAttribute('type', 'button');
  openButton.className = 'button button-primary';
  openButton.textContent = 'Abrir enlace';
  dialogActions.append(cancelButton, openButton);
  dialog.append(dialogTitle, dialogText, dialogUrl, dialogActions);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);

  const toast = document.createElement('div');
  toast.className = 'links-toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.hidden = true;
  reading.appendChild(toast);

  let docToken = 0;
  let activeDocumentId = '';
  let outlineController: AbortController | undefined;
  let pageLinksController: AbortController | undefined;
  let confirmationUrl = '';
  let pendingDestination: LinkDestination | undefined;
  let toastTimer = 0;
  let linksErrorShown = false;
  let linksTruncatedShown = false;
  const linkCache = new Map<number, PageLinksPayload>();
  const pendingLinks = new Map<number, Promise<PageLinksPayload | undefined>>();
  const mountedPages = new Set<number>();

  function showToast(message: string): void {
    toast.textContent = message;
    toast.hidden = false;
    if (toastTimer !== 0) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastTimer = 0;
      toast.hidden = true;
    }, TOAST_DURATION_MS);
  }

  function closeConfirmation(): void {
    backdrop.hidden = true;
    confirmationUrl = '';
  }

  function showExternalConfirmation(uri: string): void {
    confirmationUrl = uri;
    dialogUrl.textContent = uri;
    backdrop.hidden = false;
    openButton.focus();
  }

  function applyDestination(destination: LinkDestination): void {
    applyLinkDestination(viewer, destination);
    viewer.panel.closeIfCovering();
  }

  function navigateTo(destination: LinkDestination): void {
    const documentInfo = viewer.getDocument();
    if (documentInfo === undefined) return;
    if (
      !Number.isInteger(destination.pageIndex) ||
      destination.pageIndex < 0 ||
      destination.pageIndex >= documentInfo.pageCount
    ) {
      pendingDestination = undefined;
      showToast('El destino no pertenece a este documento');
      return;
    }
    if (!viewer.hasPageGeometry(destination.pageIndex)) {
      pendingDestination = destination;
      viewer.scrollToPage(destination.pageIndex);
      viewer.panel.closeIfCovering();
      return;
    }
    pendingDestination = undefined;
    applyDestination(destination);
  }

  function applyPendingDestination(): void {
    const pending = pendingDestination;
    if (pending === undefined) return;
    if (!viewer.hasPageGeometry(pending.pageIndex)) return;
    pendingDestination = undefined;
    applyDestination(pending);
  }

  const effects: LinkEffects = {
    navigate(destination) {
      navigateTo(destination);
    },
    confirm(uri) {
      showExternalConfirmation(uri);
      return false;
    },
    openExternal(uri) {
      openExternalUrl(uri, (url, target, features) => window.open(url, target, features));
    },
  };

  function handleTarget(target: LinkTarget): void {
    const plan = activateLink(target, effects);
    if (plan.kind === 'ignored') showToast(plan.reason);
  }

  function measureOutline(): void {
    const layout = viewer.getLayout();
    outlineView.measure((destination) => {
      const page = layout?.pages[destination.pageIndex];
      if (page === undefined) return undefined;
      if (destination.top === undefined) return page.top;
      const left = destination.left ?? viewer.getPageGeometry(destination.pageIndex).cropBox.left;
      const point = viewer.toPageCss(destination.pageIndex, left, destination.top);
      return page.top + Math.max(0, point?.y ?? 0);
    });
    followOutline();
  }

  function followOutline(): void {
    outlineView.follow(viewer.getStage().scrollTop + CURRENT_SECTION_MARGIN);
  }

  async function loadOutline(documentId: string, token: number): Promise<void> {
    outlineController?.abort();
    const controller = new AbortController();
    outlineController = controller;
    outlineView.render({ kind: 'loading' });
    try {
      const response = await viewer.request(
        `/api/documents/${encodeURIComponent(documentId)}/outline`,
        controller.signal,
      );
      if (!response.ok) throw await responseError(response);
      const body: unknown = await response.json();
      if (token !== docToken || activeDocumentId !== documentId) return;
      const payload = parseOutlinePayload(body);
      outlineView.render({ kind: 'ready', ...payload });
      measureOutline();
    } catch (error) {
      if (isAbortError(error) || token !== docToken) return;
      outlineView.render({ kind: 'failed' });
    }
  }

  function loadPageLinks(
    page: number,
    documentId: string,
    controller: AbortController,
  ): Promise<PageLinksPayload | undefined> {
    return (async (): Promise<PageLinksPayload | undefined> => {
      try {
        const response = await viewer.request(
          `/api/documents/${encodeURIComponent(documentId)}/links/${page}`,
          controller.signal,
        );
        if (!response.ok) throw await responseError(response);
        const body: unknown = await response.json();
        if (activeDocumentId !== documentId || controller.signal.aborted) return undefined;
        const payload = parsePageLinksPayload(body);
        linkCache.set(page, payload);
        if (linkCache.size > MAX_PAGE_LINKS) {
          const oldest = linkCache.keys().next();
          if (oldest.done !== true) linkCache.delete(oldest.value);
        }
        if (payload.truncated && !linksTruncatedShown) {
          linksTruncatedShown = true;
          showToast('No se muestran todos los enlaces de la página.');
        }
        return payload;
      } catch (error) {
        if (!isAbortError(error) && !controller.signal.aborted && !linksErrorShown) {
          linksErrorShown = true;
          showToast('No se pudieron leer todos los enlaces del documento.');
        }
        return undefined;
      }
    })();
  }

  function ensurePageLinks(page: number): Promise<PageLinksPayload | undefined> {
    const cached = linkCache.get(page);
    if (cached !== undefined) {
      linkCache.delete(page);
      linkCache.set(page, cached);
      return Promise.resolve(cached);
    }
    const pending = pendingLinks.get(page);
    if (pending !== undefined) return pending;
    const controller = pageLinksController;
    const documentId = activeDocumentId;
    if (controller === undefined || documentId.length === 0) return Promise.resolve(undefined);
    const promise = loadPageLinks(page, documentId, controller);
    pendingLinks.set(page, promise);
    void promise.finally(() => {
      if (pendingLinks.get(page) === promise) pendingLinks.delete(page);
    });
    return promise;
  }

  function quadPolygon(
    geometry: PageGeometry,
    quad: readonly LinkPoint[],
    rect: {
      readonly left: number;
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
    },
  ): string | undefined {
    if (quad.length !== 4) return undefined;
    const width = rect.right - rect.left;
    const height = rect.bottom - rect.top;
    if (!(width > 0) || !(height > 0)) return undefined;
    const points = quad.map((point) => pagePointToDisplay(geometry, point.x, point.y));
    let centerX = 0;
    let centerY = 0;
    for (const point of points) {
      centerX += point.x;
      centerY += point.y;
    }
    centerX /= points.length;
    centerY /= points.length;
    points.sort(
      (left, right) =>
        Math.atan2(left.y - centerY, left.x - centerX) -
        Math.atan2(right.y - centerY, right.x - centerX),
    );
    const parts: string[] = [];
    for (const point of points) {
      const x = ((point.x - rect.left) / width) * 100;
      const y = ((point.y - rect.top) / height) * 100;
      parts.push(`${x}% ${y}%`);
    }
    return `polygon(${parts.join(', ')})`;
  }

  function renderPageLinks(page: number): void {
    const info = viewer.getPageElement(page);
    if (info === undefined) return;
    let layer = info.overlay.querySelector('.link-hotspots');
    if (layer === null) {
      layer = document.createElement('div');
      layer.className = 'link-hotspots';
      info.overlay.appendChild(layer);
    }
    layer.textContent = '';
    const payload = linkCache.get(page);
    if (payload === undefined || payload.links.length === 0) return;
    const links = payload.links;
    const geometry = viewer.getPageGeometry(page);
    for (const link of links) {
      const plan = planLinkAction(link.target);
      if (plan.kind === 'ignored') continue;
      const hotspot = document.createElement('button');
      hotspot.className = plan.kind === 'confirm-web' ? 'link-hotspot is-web' : 'link-hotspot';
      hotspot.setAttribute('type', 'button');
      const rect = linkDisplayRect(geometry, link.rect);
      const left = rect.left * 100;
      const top = rect.top * 100;
      const width = (rect.right - rect.left) * 100;
      const height = (rect.bottom - rect.top) * 100;
      hotspot.style.setProperty('left', `${left}%`);
      hotspot.style.setProperty('top', `${top}%`);
      hotspot.style.setProperty('width', `${Math.max(width, 0)}%`);
      hotspot.style.setProperty('height', `${Math.max(height, 0)}%`);
      if (link.quad !== undefined) {
        const polygon = quadPolygon(geometry, link.quad, rect);
        if (polygon !== undefined) hotspot.style.setProperty('clip-path', polygon);
      }
      const label =
        plan.kind === 'confirm-web'
          ? `Abrir enlace externo: ${plan.uri}`
          : `Ir a la página ${plan.destination.pageIndex + 1}`;
      hotspot.setAttribute('aria-label', label);
      hotspot.title = label;
      hotspot.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        handleTarget(link.target);
      });
      layer.appendChild(hotspot);
    }
  }

  function renderAllPageLinks(): void {
    for (const page of mountedPages) renderPageLinks(page);
  }

  function handleDocument(documentInfo: { readonly id: string } | undefined): void {
    docToken += 1;
    const token = docToken;
    pageLinksController?.abort();
    pageLinksController = undefined;
    outlineController?.abort();
    outlineController = undefined;
    pendingLinks.clear();
    linkCache.clear();
    mountedPages.clear();
    linksErrorShown = false;
    linksTruncatedShown = false;
    pendingDestination = undefined;
    activeDocumentId = documentInfo?.id ?? '';
    closeConfirmation();
    if (documentInfo === undefined) {
      outlineView.render({ kind: 'empty' });
      renderAllPageLinks();
      return;
    }
    pageLinksController = new AbortController();
    void loadOutline(documentInfo.id, token);
    for (const page of viewer.getVisiblePages()) {
      void ensurePageLinks(page).then((links) => {
        if (links !== undefined) renderPageLinks(page);
      });
    }
    renderAllPageLinks();
  }

  cancelButton.addEventListener('click', () => {
    closeConfirmation();
  });
  openButton.addEventListener('click', () => {
    const uri = confirmationUrl;
    closeConfirmation();
    if (uri.length === 0) return;
    effects.openExternal(uri);
  });
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) closeConfirmation();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !backdrop.hidden) {
      event.preventDefault();
      closeConfirmation();
    }
  });

  viewer.onDocument(handleDocument);
  viewer.onPageMounted((info) => {
    mountedPages.add(info.page);
    renderPageLinks(info.page);
    applyPendingDestination();
    void ensurePageLinks(info.page).then((links) => {
      if (links !== undefined) renderPageLinks(info.page);
    });
  });
  viewer.onPageUnmounted((page) => {
    mountedPages.delete(page);
  });
  viewer.onScroll(followOutline);
  viewer.onLayout(() => {
    applyPendingDestination();
    measureOutline();
    if (activeDocumentId.length > 0) {
      for (const page of viewer.getVisiblePages()) {
        void ensurePageLinks(page).then((links) => {
          if (links !== undefined) renderPageLinks(page);
        });
      }
    }
    renderAllPageLinks();
  });

  handleDocument(viewer.getDocument());
}

void whenViewerReady().then((viewer) => {
  initLinks(viewer);
});
