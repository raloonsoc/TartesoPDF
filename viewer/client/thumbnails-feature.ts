import { type Viewer, whenViewerReady } from './app.ts';
import { messageOf, needElement } from './dom.ts';
import { ByteLruCache } from './page-cache.ts';
import {
  scrollToShowThumbnail,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  thumbnailGridHeight,
  thumbnailPosition,
  visibleThumbnails,
} from './thumbnail-grid.ts';
import { ThumbnailQueue } from './thumbnail-queue.ts';

const CACHE_BYTES = 32 * 1024 * 1024;
const MAX_PIXEL_RATIO = 2;
const BYTES_PER_PIXEL = 4;

type Thumbnail = {
  readonly button: ViewerElement;
  readonly paper: ViewerElement;
};

export function initThumbnails(viewer: Viewer): void {
  const panel = needElement('pages-panel');
  const grid = needElement('thumbnail-grid');
  const mounted = new Map<number, Thumbnail>();
  let cache = createCache();
  let queue: ThumbnailQueue | undefined;
  let pageCount = 0;
  let currentPage = 0;
  let frame = 0;
  let wasShown = false;

  function createCache(): ByteLruCache<number, ViewerCanvas> {
    return new ByteLruCache(
      CACHE_BYTES,
      (canvas) => canvas.width * canvas.height * BYTES_PER_PIXEL,
    );
  }

  function isShown(): boolean {
    return pageCount > 0 && viewer.panel.isOpen() && viewer.tabs.getActive() === 'pages';
  }

  function describe({ button, paper }: Thumbnail, page: number, failure = ''): void {
    const label = `Ir a la página ${page + 1}`;
    button.setAttribute('aria-label', failure === '' ? label : `${label}, sin miniatura`);
    button.title = failure;
    paper.className = failure === '' ? 'thumbnail-paper' : 'thumbnail-paper is-failed';
  }

  function mount(page: number): void {
    const button = document.createElement('button');
    button.className = 'thumbnail';
    button.setAttribute('type', 'button');
    const { left, top } = thumbnailPosition(page);
    button.style.setProperty('left', `${left}px`);
    button.style.setProperty('top', `${top}px`);
    const paper = document.createElement('span');
    describe({ button, paper }, page);
    const canvas = cache.get(page);
    if (canvas !== undefined) paper.append(canvas);
    button.append(paper, String(page + 1));
    if (page === currentPage) button.setAttribute('aria-current', 'page');
    button.addEventListener('click', () => {
      viewer.scrollToPage(page);
      viewer.panel.closeIfCovering();
    });
    mounted.set(page, { button, paper });
    grid.append(button);
  }

  function refresh(): void {
    if (!isShown()) {
      wasShown = false;
      queue?.want([]);
      return;
    }
    if (!wasShown) {
      wasShown = true;
      panel.scrollTop = scrollToShowThumbnail(currentPage, panel.scrollTop, panel.clientHeight);
    }
    const { start, end } = visibleThumbnails(panel.scrollTop, panel.clientHeight, pageCount);
    for (const [page, { button }] of mounted) {
      if (page >= start && page < end) continue;
      button.remove();
      mounted.delete(page);
    }
    const missing: number[] = [];
    for (let page = start; page < end; page += 1) {
      if (!mounted.has(page)) mount(page);
      if (!cache.has(page)) missing.push(page);
    }
    queue?.want(missing);
  }

  function scheduleRefresh(): void {
    if (frame !== 0) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      refresh();
    });
  }

  function copyReadPage(page: number, canvas: ViewerCanvas): boolean {
    const read = viewer.getPageElement(page);
    if (read === undefined || !read.element.classList.contains('is-rendered')) return false;
    const { width, height } = read.canvas;
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    const scale = Math.min(THUMBNAIL_WIDTH / width, THUMBNAIL_HEIGHT / height) * ratio;
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (context === null) return false;
    context.imageSmoothingQuality = 'high';
    context.drawImage(read.canvas, 0, 0, canvas.width, canvas.height);
    return true;
  }

  async function draw(page: number, signal: AbortSignal): Promise<void> {
    const canvas = document.createElement('canvas');
    if (!copyReadPage(page, canvas)) {
      const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
      const side = Math.round(THUMBNAIL_HEIGHT * ratio);
      const rendered = await viewer.renderPage(page, side, signal);
      if (signal.aborted) return;
      canvas.width = rendered.width;
      canvas.height = rendered.height;
      const image = new ImageData(rendered.pixels, rendered.width, rendered.height);
      canvas.getContext('2d')?.putImageData(image, 0, 0);
    }
    cache.set(page, canvas);
    const thumbnail = mounted.get(page);
    if (thumbnail === undefined) return;
    describe(thumbnail, page);
    thumbnail.paper.textContent = '';
    thumbnail.paper.append(canvas);
  }

  function showFailure(page: number, error: unknown): void {
    const thumbnail = mounted.get(page);
    if (thumbnail === undefined) return;
    describe(thumbnail, page, messageOf(error));
    thumbnail.paper.textContent = 'Sin miniatura';
  }

  function followReading(): void {
    const page = viewer.getCurrentPage();
    if (page === currentPage) return;
    mounted.get(currentPage)?.button.removeAttribute('aria-current');
    currentPage = page;
    mounted.get(page)?.button.setAttribute('aria-current', 'page');
    showCurrent();
  }

  function showCurrent(): void {
    if (!isShown()) return;
    panel.scrollTop = scrollToShowThumbnail(currentPage, panel.scrollTop, panel.clientHeight);
    scheduleRefresh();
  }

  function handleDocument(documentInfo: { readonly pageCount: number } | undefined): void {
    queue?.dispose();
    queue = undefined;
    cache = createCache();
    mounted.clear();
    grid.textContent = '';
    panel.scrollTop = 0;
    currentPage = 0;
    pageCount = documentInfo?.pageCount ?? 0;
    grid.style.setProperty('height', `${thumbnailGridHeight(pageCount)}px`);
    if (documentInfo === undefined) return;
    queue = new ThumbnailQueue({
      isReadingIdle: () => viewer.isReadingIdle(),
      whenReadingIdle: () => viewer.whenReadingIdle(),
      draw,
      onFailure: showFailure,
    });
    scheduleRefresh();
  }

  panel.addEventListener('scroll', scheduleRefresh, { passive: true });
  viewer.onDocument(handleDocument);
  viewer.onScroll(followReading);
  viewer.onLayout(scheduleRefresh);
  viewer.tabs.onChange(scheduleRefresh);
  handleDocument(viewer.getDocument());
}

void whenViewerReady().then(initThumbnails);
