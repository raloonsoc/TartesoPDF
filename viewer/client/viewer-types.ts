import type { DocumentSummary, RenderedPage } from './api.ts';
import type { FitMode, PageLayout, StripLayout } from './layout.ts';
import type { LinkDestination } from './links-model.ts';
import type { PageElementInfo } from './page-view.ts';
import type { PanelTabs } from './panel-tabs.ts';
import type { PageGeometry } from './page-geometry.ts';
import type { SidePanel } from './side-panel.ts';

export type PageMetrics = PageLayout & {
  readonly zoom: number;
};

export type LayoutState = {
  readonly layout: StripLayout;
  readonly visiblePages: readonly number[];
};

export type PagePoint = {
  readonly page: number;
  readonly xPoints: number;
  readonly yPoints: number;
};

export type ScrollAlignment = 'center' | 'top-left';

export type Viewer = {
  readonly panel: SidePanel;
  readonly tabs: PanelTabs;
  notify(message: string): void;
  navigateTo(destination: LinkDestination): void;
  request(path: string, signal?: AbortSignal): Promise<Response>;
  getDocument(): DocumentSummary | undefined;
  getLayout(): StripLayout | undefined;
  getZoom(): number;
  getFitMode(): FitMode;
  getVisiblePages(): readonly number[];
  getCurrentPage(): number;
  renderPage(page: number, side: number, signal: AbortSignal): Promise<RenderedPage>;
  isReadingIdle(): boolean;
  whenReadingIdle(): Promise<void>;
  getPageMetrics(page: number): PageMetrics | undefined;
  getPageGeometry(page: number): PageGeometry;
  hasPageGeometry(page: number): boolean;
  getPageElement(page: number): PageElementInfo | undefined;
  getStage(): ViewerElement;
  setZoom(zoom: number, anchor?: { readonly clientX: number; readonly clientY: number }): void;
  zoomBy(factor: number, anchor?: { readonly clientX: number; readonly clientY: number }): void;
  fitWidth(page?: number): void;
  fitPage(page: number): void;
  scrollToPage(page: number): void;
  scrollToPagePoint(
    page: number,
    xPoints: number,
    yPoints: number,
    alignment?: ScrollAlignment,
  ): void;
  toPageCss(
    page: number,
    xPoints: number,
    yPoints: number,
  ): { readonly x: number; readonly y: number } | undefined;
  fromClientPoint(clientX: number, clientY: number): PagePoint | undefined;
  onArrive(listener: (destination: LinkDestination) => void): () => void;
  onDocument(listener: (document: DocumentSummary | undefined) => void): () => void;
  onLayout(listener: (state: LayoutState) => void): () => void;
  onScroll(listener: () => void): () => void;
  onPageMounted(listener: (info: PageElementInfo) => void): () => void;
  onPageUnmounted(listener: (page: number) => void): () => void;
};
