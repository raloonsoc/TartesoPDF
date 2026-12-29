import { type Viewer, whenViewerReady } from './app.ts';
import { isAbortError } from './dom.ts';
import {
  activateLink,
  type LinkEffects,
  type LinkPoint,
  type LinkTarget,
  linkDisplayRect,
  openExternalUrl,
  type PageLinksPayload,
  parsePageLinksPayload,
  planLinkAction,
} from './links-model.ts';
import { type PageGeometry, pagePointToDisplay } from './page-geometry.ts';
import { responseError } from './response-error.ts';

const MAX_PAGE_LINKS = 64;

function initLinks(viewer: Viewer): void {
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

  let activeDocumentId = '';
  let pageLinksController: AbortController | undefined;
  let confirmationUrl = '';
  let linksErrorShown = false;
  let linksTruncatedShown = false;
  const linkCache = new Map<number, PageLinksPayload>();
  const pendingLinks = new Map<number, Promise<PageLinksPayload | undefined>>();
  const mountedPages = new Set<number>();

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

  const effects: LinkEffects = {
    navigate(destination) {
      viewer.navigateTo(destination);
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
    if (plan.kind === 'ignored') viewer.notify(plan.reason);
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
          viewer.notify('No se muestran todos los enlaces de la página.');
        }
        return payload;
      } catch (error) {
        if (!isAbortError(error) && !controller.signal.aborted && !linksErrorShown) {
          linksErrorShown = true;
          viewer.notify('No se pudieron leer todos los enlaces del documento.');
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
    pageLinksController?.abort();
    pageLinksController = undefined;
    pendingLinks.clear();
    linkCache.clear();
    mountedPages.clear();
    linksErrorShown = false;
    linksTruncatedShown = false;
    activeDocumentId = documentInfo?.id ?? '';
    closeConfirmation();
    if (documentInfo === undefined) {
      renderAllPageLinks();
      return;
    }
    pageLinksController = new AbortController();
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
    void ensurePageLinks(info.page).then((links) => {
      if (links !== undefined) renderPageLinks(info.page);
    });
  });
  viewer.onPageUnmounted((page) => {
    mountedPages.delete(page);
  });
  viewer.onLayout(() => {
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
