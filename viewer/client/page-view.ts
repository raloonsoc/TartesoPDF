import type { RenderedPage } from './api.ts';
import type { PageLayout, StripLayout } from './layout.ts';

export type PageElementInfo = {
  readonly page: number;
  readonly element: ViewerElement;
  readonly overlay: ViewerElement;
  readonly canvas: ViewerCanvas;
};

export type PageViewCallbacks = {
  readonly onMounted: (info: PageElementInfo) => void;
  readonly onUnmounted: (page: number) => void;
  readonly onRetry: (page: number) => void;
  readonly cached: (page: number) => RenderedPage | undefined;
};

function showLoading(state: ViewerElement, page: number): void {
  state.textContent = String(page + 1);
  state.setAttribute('aria-label', `Cargando la página ${page + 1}`);
}

export class PageViewManager {
  private readonly mounted = new Map<number, PageElementInfo>();
  private readonly painted = new Map<number, number>();

  constructor(
    private readonly strip: ViewerElement,
    private readonly callbacks: PageViewCallbacks,
  ) {}

  has(page: number): boolean {
    return this.mounted.has(page);
  }

  get(page: number): PageElementInfo | undefined {
    return this.mounted.get(page);
  }

  numbers(): number[] {
    return [...this.mounted.keys()];
  }

  paintedSide(page: number): number | undefined {
    return this.painted.get(page);
  }

  mount(page: number, layoutPage: PageLayout): void {
    if (this.mounted.has(page)) return;
    const element = document.createElement('article');
    element.className = 'page';
    element.dataset.page = String(page);
    element.setAttribute('aria-label', `Página ${page + 1}`);
    const canvas = document.createElement('canvas');
    canvas.className = 'page-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    const state = document.createElement('div');
    state.className = 'page-state';
    showLoading(state, page);
    const overlay = document.createElement('div');
    overlay.className = 'page-overlay';
    element.append(canvas, state, overlay);
    this.applyStyle({ page, element, overlay, canvas }, layoutPage);
    this.strip.appendChild(element);
    const info: PageElementInfo = { page, element, overlay, canvas };
    this.mounted.set(page, info);
    const cached = this.callbacks.cached(page);
    if (cached !== undefined) this.paint(page, cached);
    this.callbacks.onMounted(info);
  }

  unmount(page: number): void {
    const info = this.mounted.get(page);
    if (info === undefined) return;
    this.callbacks.onUnmounted(page);
    this.mounted.delete(page);
    this.painted.delete(page);
    info.canvas.width = 0;
    info.canvas.height = 0;
    info.element.remove();
  }

  clear(): void {
    for (const page of this.numbers()) this.unmount(page);
  }

  applyStyles(layout: StripLayout): void {
    for (const info of this.mounted.values()) {
      const layoutPage = layout.pages[info.page];
      if (layoutPage !== undefined) this.applyStyle(info, layoutPage);
    }
  }

  paint(page: number, rendered: RenderedPage): void {
    const info = this.mounted.get(page);
    if (info === undefined) return;
    const context = info.canvas.getContext('2d');
    if (context === null) return;
    const image = new ImageData(rendered.pixels, rendered.width, rendered.height);
    info.canvas.width = rendered.width;
    info.canvas.height = rendered.height;
    context.putImageData(image, 0, 0);
    info.element.classList.add('is-rendered');
    info.element.classList.remove('has-error');
    this.painted.set(page, rendered.side);
  }

  showError(page: number, message: string): void {
    const info = this.mounted.get(page);
    if (info === undefined) return;
    info.element.classList.add('has-error');
    const state = info.element.querySelector('.page-state');
    if (state === null) return;
    const title = document.createElement('strong');
    title.className = 'page-error-title';
    title.textContent = `No se ha podido dibujar la página ${page + 1}`;
    const reason = document.createElement('p');
    reason.textContent = message;
    const retry = document.createElement('button');
    retry.className = 'button button-primary page-retry';
    retry.setAttribute('type', 'button');
    retry.textContent = 'Reintentar';
    retry.addEventListener('click', () => {
      info.element.classList.remove('has-error');
      showLoading(state, page);
      this.callbacks.onRetry(page);
    });
    state.textContent = '';
    state.removeAttribute('aria-label');
    state.append(title, reason, retry);
  }

  private applyStyle(info: PageElementInfo, layoutPage: PageLayout): void {
    info.element.style.setProperty('left', `${layoutPage.left}px`);
    info.element.style.setProperty('top', `${layoutPage.top}px`);
    info.element.style.setProperty('width', `${layoutPage.width}px`);
    info.element.style.setProperty('height', `${layoutPage.height}px`);
  }
}
