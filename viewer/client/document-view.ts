import type { DocumentSummary, RenderedPage } from './api.ts';
import type { DocumentSession } from './document-session.ts';
import { isAbortError, messageOf } from './dom.ts';
import {
  buildStripLayout,
  currentPageForScroll,
  DEFAULT_ZOOM,
  type FitMode,
  fitZoom,
  PAGE_TOP_MARGIN,
  type PageSize,
  type StripLayout,
  type Viewport,
  visiblePageRange,
} from './layout.ts';
import { ByteLruCache } from './page-cache.ts';
import { DEFAULT_PAGE_SIZE, PageGeometryStore } from './page-geometry-store.ts';
import type { PageGeometry } from './page-geometry.ts';
import { PageScheduler, type PageNeed, type PageSource } from './page-scheduler.ts';
import { type PageElementInfo, PageViewManager } from './page-view.ts';
import { preparingStatus, previewStatus, renderedStatus } from './status.ts';
import {
  captureAnchor,
  centerPoint,
  clientPointToPagePoint,
  pagePointToCss,
  restoreAnchor,
} from './viewer-geometry.ts';
import type { LayoutState, PageMetrics, PagePoint, ScrollAlignment } from './viewer-types.ts';

const CACHE_BYTES = 128 * 1024 * 1024;
const PREVIEW_SIDE = 420;
const SHARP_DELAY_MS = 140;
const MAX_CONCURRENT_RENDERS = 2;
const MOUNT_OVERSCAN = 180;
const MIN_CLIENT_SIDE = 64;
const MAX_CLIENT_SIDE = 3000;
const MAX_DEVICE_PIXEL_RATIO = 2;
const MAX_ZOOM = 4;
const MIN_ZOOM = 0.25;
const MIN_VIEWPORT_WIDTH = 320;
const NO_DOCUMENT_STATUS = 'PDF de hasta 64 MiB';

export type DocumentViewOptions = {
  readonly session: DocumentSession;
  readonly stage: ViewerElement;
  readonly strip: ViewerElement;
  readonly reader: ViewerElement;
  readonly welcome: ViewerElement;
  readonly welcomeStatus: ViewerElement;
  readonly documentName: ViewerElement;
  readonly pageInfo: ViewerElement;
  readonly prevPage: ViewerElement;
  readonly nextPage: ViewerElement;
  readonly zoomValue: ViewerElement;
  readonly status: ViewerElement;
  readonly alert: ViewerElement;
  readonly alertText: ViewerElement;
};

export class DocumentView {
  private documentInfo: DocumentSummary | undefined;
  private currentLayout: StripLayout | undefined;
  private currentScheduler: PageScheduler | undefined;
  private currentCache: ByteLruCache<number, RenderedPage> | undefined;
  private currentVisible: readonly number[] = [];
  private currentPage = 0;
  private zoom = DEFAULT_ZOOM;
  private fitMode: FitMode = 'width';
  private readonly geometry = new PageGeometryStore();
  private rebuildQueued = false;
  private readonly documentListeners = new Set<(document: DocumentSummary | undefined) => void>();
  private readonly scrollListeners = new Set<() => void>();
  private readonly layoutListeners = new Set<(state: LayoutState) => void>();
  private readonly mountedListeners = new Set<(info: PageElementInfo) => void>();
  private readonly unmountedListeners = new Set<(page: number) => void>();
  private readonly pageViews: PageViewManager;
  private readonly stage: ViewerElement;
  private readonly strip: ViewerElement;
  private readonly reader: ViewerElement;
  private readonly welcome: ViewerElement;
  private readonly welcomeStatus: ViewerElement;
  private readonly documentName: ViewerElement;
  private readonly pageInfo: ViewerElement;
  private readonly prevPage: ViewerElement;
  private readonly nextPage: ViewerElement;
  private readonly zoomValue: ViewerElement;
  private readonly status: ViewerElement;
  private readonly alert: ViewerElement;
  private readonly alertText: ViewerElement;
  private readonly session: DocumentSession;

  constructor(options: DocumentViewOptions) {
    this.session = options.session;
    this.stage = options.stage;
    this.strip = options.strip;
    this.reader = options.reader;
    this.welcome = options.welcome;
    this.welcomeStatus = options.welcomeStatus;
    this.documentName = options.documentName;
    this.pageInfo = options.pageInfo;
    this.prevPage = options.prevPage;
    this.nextPage = options.nextPage;
    this.zoomValue = options.zoomValue;
    this.status = options.status;
    this.alert = options.alert;
    this.alertText = options.alertText;
    this.pageViews = new PageViewManager(options.strip, {
      onMounted: (info) => this.emitMounted(info),
      onUnmounted: (page) => this.emitUnmounted(page),
      onRetry: (page) => this.currentScheduler?.retry(page),
      cached: (page) => this.currentCache?.get(page),
    });
  }

  setStatus(message: string): void {
    this.status.textContent = message;
    this.welcomeStatus.textContent = message;
  }

  showAlert(message: string | undefined): void {
    if (message === undefined) {
      this.alert.hidden = true;
      this.alertText.textContent = '';
      return;
    }
    this.alertText.textContent = message;
    this.alert.hidden = false;
  }

  getDocument(): DocumentSummary | undefined {
    return this.documentInfo;
  }

  getLayout(): StripLayout | undefined {
    return this.currentLayout;
  }

  getZoom(): number {
    return this.zoom;
  }

  getFitMode(): FitMode {
    return this.fitMode;
  }

  getCurrentPage(): number {
    return this.currentPage;
  }

  getVisiblePages(): readonly number[] {
    return [...this.currentVisible];
  }

  getPageMetrics(page: number): PageMetrics | undefined {
    const layoutPage = this.currentLayout?.pages[page];
    if (layoutPage === undefined) return undefined;
    return { ...layoutPage, zoom: this.currentLayout?.zoom ?? this.zoom };
  }

  getPageGeometry(page: number): PageGeometry {
    return this.geometry.geometryFor(page);
  }

  hasPageGeometry(page: number): boolean {
    return this.geometry.hasGeometry(page);
  }

  getPageElement(page: number): PageElementInfo | undefined {
    return this.pageViews.get(page);
  }

  getStage(): ViewerElement {
    return this.stage;
  }

  onDocument(listener: (document: DocumentSummary | undefined) => void): () => void {
    this.documentListeners.add(listener);
    return () => this.documentListeners.delete(listener);
  }

  onLayout(listener: (state: LayoutState) => void): () => void {
    this.layoutListeners.add(listener);
    return () => this.layoutListeners.delete(listener);
  }

  onScroll(listener: () => void): () => void {
    this.scrollListeners.add(listener);
    return () => this.scrollListeners.delete(listener);
  }

  onPageMounted(listener: (info: PageElementInfo) => void): () => void {
    this.mountedListeners.add(listener);
    return () => this.mountedListeners.delete(listener);
  }

  onPageUnmounted(listener: (page: number) => void): () => void {
    this.unmountedListeners.add(listener);
    return () => this.unmountedListeners.delete(listener);
  }

  disposeDocument(): string | undefined {
    const previousId = this.documentInfo?.id;
    this.session.clearDocument();
    this.currentScheduler?.dispose();
    this.currentScheduler = undefined;
    this.currentCache?.clear();
    this.currentCache = undefined;
    this.pageViews.clear();
    this.currentLayout = undefined;
    this.currentVisible = [];
    this.documentInfo = undefined;
    this.geometry.reset();
    this.strip.hidden = true;
    this.strip.style.setProperty('width', '0px');
    this.strip.style.setProperty('height', '0px');
    this.welcome.hidden = false;
    this.reader.hidden = true;
    this.documentName.textContent = '';
    this.setStatus(NO_DOCUMENT_STATUS);
    this.emitDocument(undefined);
    return previousId;
  }

  openDocumentSummary(summary: DocumentSummary): void {
    this.documentInfo = summary;
    this.geometry.reset();
    this.setStatus(preparingStatus(0, summary.pageCount));
    this.strip.hidden = false;
    this.reader.hidden = false;
    this.welcome.hidden = true;
    this.fitMode = 'width';
    this.zoom = this.fittedZoom(DEFAULT_PAGE_SIZE);
    this.documentName.textContent = summary.name;
    this.documentName.title = summary.name;
    const docId = summary.id;
    const cache = new ByteLruCache<number, RenderedPage>(
      CACHE_BYTES,
      (page) => page.pixels.byteLength,
    );
    this.currentCache = cache;
    const source: PageSource = {
      render: (page, side, signal) => this.session.renderPage(page, side, signal),
    };
    const scheduler = new PageScheduler({
      source,
      cache,
      previewSide: PREVIEW_SIDE,
      sharpDelayMs: SHARP_DELAY_MS,
      maxConcurrent: MAX_CONCURRENT_RENDERS,
      paintedSide: (page) => this.pageViews.paintedSide(page),
      onPreview: (page, rendered) => {
        if (this.documentInfo?.id !== docId) return;
        this.applyGeometry(page, rendered);
        this.pageViews.paint(page, rendered);
        this.setStatus(previewStatus(page, summary.pageCount));
      },
      onRendered: (page, rendered) => {
        if (this.documentInfo?.id !== docId) return;
        this.applyGeometry(page, rendered);
        this.pageViews.paint(page, rendered);
        this.setStatus(
          renderedStatus(
            page,
            summary.pageCount,
            rendered.renderMs,
            rendered.partial,
            rendered.problemCount,
          ),
        );
      },
      onError: (page, error) => {
        if (this.documentInfo?.id !== docId || isAbortError(error)) return;
        this.pageViews.showError(page, messageOf(error));
        this.setStatus(`No se pudo dibujar la página ${page + 1}`);
      },
    });
    this.currentScheduler = scheduler;
    this.emitDocument(summary);
    this.rebuildLayout(undefined, true);
  }

  setZoom(nextZoom: number, anchor?: { readonly clientX: number; readonly clientY: number }): void {
    if (this.documentInfo === undefined) return;
    const target = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, Number.isFinite(nextZoom) ? nextZoom : this.zoom),
    );
    this.fitMode = 'none';
    if (Math.abs(target - this.zoom) < 0.0001) return;
    this.zoom = target;
    this.rebuildLayout(anchor ?? centerPoint(this.stage));
  }

  fitWidth(page = this.currentPage): void {
    if (this.documentInfo === undefined || this.currentLayout === undefined) return;
    this.fit('width', page);
  }

  fitPage(page = this.currentPage): void {
    if (this.documentInfo === undefined || this.currentLayout === undefined) return;
    this.fit('page', page);
  }

  scrollToPage(page: number): void {
    if (this.documentInfo === undefined || this.currentLayout === undefined) return;
    const target = Math.min(this.documentInfo.pageCount - 1, Math.max(0, Math.round(page)));
    const layoutPage = this.currentLayout.pages[target];
    if (layoutPage === undefined) return;
    this.stage.scrollTop = Math.max(0, layoutPage.top - PAGE_TOP_MARGIN);
    this.stage.scrollLeft =
      layoutPage.width <= this.stage.clientWidth
        ? 0
        : Math.max(0, layoutPage.left - PAGE_TOP_MARGIN);
    this.refreshVisible();
  }

  scrollToPagePoint(
    page: number,
    xPoints: number,
    yPoints: number,
    alignment: ScrollAlignment = 'center',
  ): void {
    if (this.documentInfo === undefined || this.currentLayout === undefined) return;
    const layoutPage = this.currentLayout.pages[page];
    if (layoutPage === undefined) return;
    const mapped = this.toPageCss(page, xPoints, yPoints);
    if (mapped === undefined) return;
    if (alignment === 'top-left') {
      this.stage.scrollLeft = Math.max(0, layoutPage.left + mapped.x - PAGE_TOP_MARGIN);
      this.stage.scrollTop = Math.max(0, layoutPage.top + mapped.y - PAGE_TOP_MARGIN);
    } else {
      this.stage.scrollLeft = Math.max(0, layoutPage.left + mapped.x - this.stage.clientWidth / 2);
      this.stage.scrollTop = Math.max(0, layoutPage.top + mapped.y - this.stage.clientHeight / 3);
    }
    this.refreshVisible();
  }

  toPageCss(
    page: number,
    xPoints: number,
    yPoints: number,
  ): { readonly x: number; readonly y: number } | undefined {
    const layoutPage = this.currentLayout?.pages[page];
    if (layoutPage === undefined) return undefined;
    return pagePointToCss(layoutPage, this.geometry.geometryFor(page), xPoints, yPoints);
  }

  fromClientPoint(clientX: number, clientY: number): PagePoint | undefined {
    if (this.currentLayout === undefined) return undefined;
    return clientPointToPagePoint(this.stage, this.currentLayout, clientX, clientY, (page) =>
      this.geometry.geometryFor(page),
    );
  }

  refreshVisible(): void {
    if (this.documentInfo === undefined || this.currentLayout === undefined) return;
    const visible = visiblePageRange(
      this.currentLayout,
      this.stage.scrollTop,
      this.stage.clientHeight,
      0,
    );
    const mountRange = visiblePageRange(
      this.currentLayout,
      this.stage.scrollTop,
      this.stage.clientHeight,
      MOUNT_OVERSCAN,
    );
    const keep = new Set(mountRange);
    for (const page of this.pageViews.numbers()) {
      if (!keep.has(page)) this.pageViews.unmount(page);
    }
    for (const page of mountRange) {
      if (this.pageViews.has(page)) continue;
      const layoutPage = this.currentLayout.pages[page];
      if (layoutPage !== undefined) this.pageViews.mount(page, layoutPage);
    }
    this.currentVisible = visible;
    this.updatePageIndicator();
    if (this.currentScheduler !== undefined) {
      const needs: PageNeed[] = [];
      for (const page of visible) {
        needs.push({ page, side: this.desiredSideForPage(page) });
      }
      this.currentScheduler.update(needs);
    }
    for (const listener of [...this.scrollListeners]) listener();
  }

  resize(): void {
    if (this.documentInfo === undefined || this.currentLayout === undefined) return;
    this.refit(this.currentPage);
  }

  private viewport(): Viewport {
    return {
      width: Math.max(MIN_VIEWPORT_WIDTH, this.stage.clientWidth),
      height: Math.max(1, this.stage.clientHeight),
    };
  }

  private fittedZoom(size: PageSize): number {
    return fitZoom(this.fitMode, this.viewport(), size, this.zoom);
  }

  private fit(mode: FitMode, page: number): void {
    this.fitMode = mode;
    this.refit(this.clampPage(page));
  }

  private refit(page: number): void {
    this.zoom = this.fittedZoom(this.geometry.sizeFor(page));
    this.rebuildLayout(centerPoint(this.stage));
    if (this.fitMode === 'page') this.scrollToPage(page);
  }

  private clampPage(page: number): number {
    const count = this.documentInfo?.pageCount ?? 1;
    return Math.min(count - 1, Math.max(0, Math.round(page)));
  }

  private emitDocument(value: DocumentSummary | undefined): void {
    for (const listener of [...this.documentListeners]) listener(value);
  }

  private emitLayout(): void {
    if (this.currentLayout === undefined) return;
    const state: LayoutState = {
      layout: this.currentLayout,
      visiblePages: [...this.currentVisible],
    };
    for (const listener of [...this.layoutListeners]) listener(state);
  }

  private emitMounted(info: PageElementInfo): void {
    for (const listener of [...this.mountedListeners]) listener(info);
  }

  private emitUnmounted(page: number): void {
    for (const listener of [...this.unmountedListeners]) listener(page);
  }

  private desiredSideForPage(page: number): number {
    const layoutPage = this.currentLayout?.pages[page];
    const width = layoutPage?.width ?? this.geometry.sizeFor(page).widthPoints;
    const height = layoutPage?.height ?? this.geometry.sizeFor(page).heightPoints;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO);
    const side = Math.round(Math.max(width, height) * dpr);
    return Math.min(MAX_CLIENT_SIDE, Math.max(MIN_CLIENT_SIDE, side));
  }

  private updatePageIndicator(): void {
    if (this.documentInfo === undefined || this.currentLayout === undefined) {
      this.pageInfo.textContent = '—';
      return;
    }
    const selected = currentPageForScroll(this.currentLayout, this.stage.scrollTop);
    this.currentPage = selected;
    this.pageInfo.textContent = `${selected + 1} de ${this.documentInfo.pageCount}`;
    this.prevPage.disabled = selected <= 0;
    this.nextPage.disabled = selected >= this.documentInfo.pageCount - 1;
  }

  private rebuildLayout(
    anchorClient?: { readonly clientX: number; readonly clientY: number },
    resetScroll = false,
  ): void {
    if (this.documentInfo === undefined) return;
    const anchor =
      !resetScroll && this.currentLayout !== undefined && anchorClient !== undefined
        ? captureAnchor(this.stage, this.currentLayout, anchorClient.clientX, anchorClient.clientY)
        : undefined;
    const viewportWidth = this.viewport().width;
    const layout = buildStripLayout(
      this.geometry.sizes(this.documentInfo.pageCount),
      this.zoom,
      viewportWidth,
      Math.max(0, this.stage.clientHeight),
    );
    this.currentLayout = layout;
    this.strip.style.setProperty('width', `${layout.contentWidth}px`);
    this.strip.style.setProperty('height', `${layout.contentHeight}px`);
    this.pageViews.applyStyles(layout);
    if (resetScroll) {
      this.stage.scrollLeft = 0;
      this.stage.scrollTop = 0;
    } else {
      restoreAnchor(this.stage, layout, anchor);
    }
    this.zoomValue.textContent = `${Math.round(layout.zoom * 100)} %`;
    this.refreshVisible();
    this.emitLayout();
  }

  private scheduleLayoutRebuild(): void {
    if (this.rebuildQueued) return;
    this.rebuildQueued = true;
    const scheduledId = this.documentInfo?.id;
    Promise.resolve().then(() => {
      this.rebuildQueued = false;
      if (this.documentInfo === undefined || scheduledId !== this.documentInfo.id) return;
      if (this.currentLayout === undefined) return;
      this.rebuildLayout(centerPoint(this.stage));
    });
  }

  private applyGeometry(page: number, rendered: RenderedPage): void {
    if (this.documentInfo === undefined) return;
    if (!this.geometry.apply(page, rendered)) return;
    this.zoom = this.fittedZoom(this.geometry.sizeFor(this.currentPage));
    this.scheduleLayoutRebuild();
  }
}
