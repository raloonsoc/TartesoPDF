import { type Viewer, whenViewerReady } from './app.ts';
import {
  activateLink,
  type LinkDestination,
  type LinkEffects,
  type LinkPoint,
  type LinkTarget,
  linkDisplayRect,
  type OutlineEntryData,
  openExternalUrl,
  type PageLinksPayload,
  parseOutlinePayload,
  parsePageLinksPayload,
  planLinkAction,
} from './links-model.ts';
import { displayPointToPage, type PageGeometry, pagePointToDisplay } from './page-geometry.ts';

const MAX_RENDERED_OUTLINE = 2000;
const MAX_PAGE_LINKS = 64;
const TOAST_DURATION_MS = 2800;
const MAX_OUTLINE_TITLE = 1024;
const DESTINATION_MARGIN = 24;

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function installStyles(): void {
  const link = document.createElement('link');
  link.setAttribute('rel', 'stylesheet');
  link.setAttribute('href', '/styles/links.css');
  document.body.appendChild(link);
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
    const currentTop = stage.scrollTop;
    if (destination.zoom !== undefined && destination.zoom > 0) {
      viewer.setZoom(destination.zoom);
    }
    if (destination.left !== undefined || destination.top !== undefined) {
      const x = destination.left ?? (cropBox.left + cropBox.right) / 2;
      const y = destination.top ?? cropBox.top;
      viewer.scrollToPagePoint(page, x, y, 'top-left');
      if (destination.left === undefined) stage.scrollLeft = currentLeft;
      if (destination.top === undefined) stage.scrollTop = currentTop;
    } else if (destination.zoom !== undefined && destination.zoom > 0) {
      stage.scrollLeft = currentLeft;
      stage.scrollTop = currentTop;
    } else {
      viewer.scrollToPage(page);
    }
  }
}

function initLinks(viewer: Viewer): void {
  installStyles();
  const toolbar = document.querySelector('.toolbar');
  if (toolbar === null) return;

  const toggle = document.createElement('button');
  toggle.className = 'button links-toggle';
  toggle.setAttribute('type', 'button');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'outline-panel');
  toggle.textContent = 'Índice';
  toggle.hidden = true;
  toolbar.appendChild(toggle);

  const panel = document.createElement('aside');
  panel.className = 'outline-panel';
  panel.setAttribute('id', 'outline-panel');
  panel.setAttribute('aria-label', 'Índice del documento');
  panel.hidden = true;
  const panelHeader = document.createElement('header');
  panelHeader.className = 'outline-header';
  const heading = document.createElement('h2');
  heading.textContent = 'Índice';
  const close = document.createElement('button');
  close.className = 'outline-close';
  close.setAttribute('type', 'button');
  close.setAttribute('aria-label', 'Cerrar índice');
  close.textContent = '×';
  panelHeader.append(heading, close);
  const nav = document.createElement('nav');
  nav.className = 'outline-nav';
  nav.setAttribute('aria-label', 'Secciones del documento');
  const outlineStatus = document.createElement('p');
  outlineStatus.className = 'outline-status';
  outlineStatus.setAttribute('role', 'status');
  outlineStatus.setAttribute('aria-live', 'polite');
  panel.append(panelHeader, nav, outlineStatus);
  document.body.appendChild(panel);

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
  document.body.appendChild(toast);

  let docToken = 0;
  let activeDocumentId = '';
  let outline: readonly OutlineEntryData[] = [];
  let outlineTruncated = false;
  let outlineLoading = false;
  let outlineError = '';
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

  function openPanel(open: boolean): void {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.classList.toggle('is-open', open);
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
    if (window.innerWidth < 1080) openPanel(false);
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
      if (window.innerWidth < 1080) openPanel(false);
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

  function renderOutline(): void {
    nav.textContent = '';
    outlineStatus.hidden = true;
    outlineStatus.textContent = '';
    if (outlineLoading) {
      outlineStatus.textContent = 'Cargando índice…';
      outlineStatus.hidden = false;
      return;
    }
    if (outlineError.length > 0) {
      outlineStatus.textContent = outlineError;
      outlineStatus.hidden = false;
      return;
    }
    if (outline.length === 0) {
      outlineStatus.textContent = outlineTruncated
        ? 'El índice es demasiado grande para mostrarlo.'
        : 'Este documento no tiene índice.';
      outlineStatus.hidden = false;
      return;
    }
    let rendered = 0;
    let truncated = outlineTruncated;
    const buildList = (entries: readonly OutlineEntryData[], depth: number): ViewerElement => {
      const list = document.createElement('ul');
      list.className = 'outline-list';
      for (const entry of entries) {
        if (rendered >= MAX_RENDERED_OUTLINE) {
          truncated = true;
          break;
        }
        rendered += 1;
        const item = document.createElement('li');
        item.className = 'outline-item';
        const title = entry.title.slice(0, MAX_OUTLINE_TITLE).trim() || '(Sin título)';
        const destination = entry.destination;
        if (destination !== undefined) {
          const button = document.createElement('button');
          button.className = 'outline-link';
          button.setAttribute('type', 'button');
          button.textContent = title;
          button.style.setProperty('--outline-depth', String(depth));
          button.addEventListener('click', () => {
            navigateTo(destination);
          });
          item.appendChild(button);
        } else {
          const label = document.createElement('span');
          label.className = 'outline-label';
          label.textContent = title;
          label.style.setProperty('--outline-depth', String(depth));
          item.appendChild(label);
        }
        if (entry.children.length > 0) {
          item.appendChild(buildList(entry.children, depth + 1));
        }
        list.appendChild(item);
      }
      return list;
    };
    nav.appendChild(buildList(outline, 0));
    if (truncated) {
      outlineStatus.textContent = 'Se muestra solo una parte del índice.';
      outlineStatus.hidden = false;
    }
  }

  async function loadOutline(documentId: string, token: number): Promise<void> {
    outlineController?.abort();
    const controller = new AbortController();
    outlineController = controller;
    outlineLoading = true;
    outlineTruncated = false;
    outlineError = '';
    renderOutline();
    try {
      const response = await viewer.request(
        `/api/documents/${encodeURIComponent(documentId)}/outline`,
        controller.signal,
      );
      if (!response.ok) throw await responseError(response);
      const body: unknown = await response.json();
      if (token !== docToken || activeDocumentId !== documentId) return;
      const payload = parseOutlinePayload(body);
      outline = payload.entries;
      outlineTruncated = payload.truncated;
    } catch (error) {
      if (isAbortError(error) || token !== docToken) return;
      outline = [];
      outlineTruncated = false;
      outlineError = 'No se pudo leer el índice del documento.';
    } finally {
      if (token === docToken && activeDocumentId === documentId) {
        outlineLoading = false;
        renderOutline();
      }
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
    outline = [];
    outlineTruncated = false;
    outlineLoading = false;
    outlineError = '';
    pendingDestination = undefined;
    activeDocumentId = documentInfo?.id ?? '';
    closeConfirmation();
    if (documentInfo === undefined) {
      toggle.hidden = true;
      openPanel(false);
      renderOutline();
      renderAllPageLinks();
      return;
    }
    toggle.hidden = false;
    pageLinksController = new AbortController();
    renderOutline();
    void loadOutline(documentInfo.id, token);
    for (const page of viewer.getVisiblePages()) {
      void ensurePageLinks(page).then((links) => {
        if (links !== undefined) renderPageLinks(page);
      });
    }
    renderAllPageLinks();
  }

  toggle.addEventListener('click', () => {
    openPanel(panel.hidden);
  });
  close.addEventListener('click', () => {
    openPanel(false);
  });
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
  viewer.onLayout(() => {
    applyPendingDestination();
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
