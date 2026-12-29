import { describe, expect, test } from 'bun:test';
import { initSearch } from '../viewer/client/search-feature.ts';
import { scrollToShowThumbnail } from '../viewer/client/thumbnail-grid.ts';
import { initThumbnails } from '../viewer/client/thumbnails-feature.ts';
import type { Viewer } from '../viewer/client/viewer-types.ts';
import { fakeEvent, withFakePage } from './viewer-fake-dom.ts';

const WORD = 'piedra';
const SEARCH_PAUSE_MS = 220;
const FRAME_PAUSE_MS = 5;
const ignore = (): void => {};
const unsubscribe = () => ignore;

function textResponse(page: number): Response {
  const glyphs = [...WORD].map((text, index) => ({ text, x: index * 6, y: 700, width: 6 }));
  return Response.json({ page, glyphs, truncated: false, completion: 'complete' });
}

function searchViewer(pageCount: number, beforeLastPage: Promise<void>) {
  const visited: number[] = [];
  const viewer = {
    panel: { isOpen: () => true, open: ignore, close: ignore, closeIfCovering: ignore },
    tabs: { getActive: () => undefined, setSearching: ignore, onChange: ignore },
    getDocument: () => ({ id: 'doc', name: 'prueba.pdf', pageCount, size: 4 }),
    getLayout: () => undefined,
    request: async (path: string) => {
      const page = Number(path.split('/').at(-1));
      if (page === pageCount - 1) await beforeLastPage;
      return textResponse(page);
    },
    scrollToPagePoint: (page: number) => visited.push(page),
    toPageCss: () => undefined,
    onDocument: unsubscribe,
    onLayout: unsubscribe,
    onPageMounted: unsubscribe,
    onPageUnmounted: unsubscribe,
  };
  return { viewer: viewer as unknown as Viewer, visited };
}

async function searchChoosing(row: number | undefined) {
  let finish = ignore;
  const beforeLastPage = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { viewer, visited } = searchViewer(4, beforeLastPage);
  return withFakePage(async (page) => {
    initSearch(viewer);
    const input = page.getElementById('search-input');
    input.value = WORD;
    input.emit('input', fakeEvent());
    await Bun.sleep(SEARCH_PAUSE_MS);
    const rows = page.created.filter(({ className }) => className === 'search-result');
    expect(rows).toHaveLength(3);
    if (row !== undefined) rows[row]?.emit('click', fakeEvent());
    finish();
    await Bun.sleep(FRAME_PAUSE_MS);
    return { visited, count: page.getElementById('search-count').textContent };
  });
}

describe('elección durante la búsqueda del visor', () => {
  test('al terminar conserva el resultado que se eligió mientras buscaba', async () => {
    expect(await searchChoosing(2)).toEqual({ visited: [2], count: '3 de 4' });
  });

  test('sin elección va al primer resultado', async () => {
    expect(await searchChoosing(undefined)).toEqual({ visited: [0], count: '1 de 4' });
  });
});

describe('miniatura de la página actual', () => {
  test('se ve al reabrir el panel y no impide explorar las demás', async () => {
    let isOpen = true;
    let currentPage = 0;
    let emitScroll = ignore;
    let emitLayout = ignore;
    const viewer = {
      panel: { isOpen: () => isOpen, open: ignore, close: ignore, closeIfCovering: ignore },
      tabs: { getActive: () => 'pages', setSearching: ignore, onChange: ignore },
      getDocument: () => ({ id: 'doc', name: 'prueba.pdf', pageCount: 1000, size: 4 }),
      getCurrentPage: () => currentPage,
      getPageElement: () => undefined,
      isReadingIdle: () => true,
      renderPage: () => new Promise(ignore),
      onDocument: unsubscribe,
      onScroll: (listener: () => void) => {
        emitScroll = listener;
      },
      onLayout: (listener: () => void) => {
        emitLayout = listener;
      },
    };
    await withFakePage(async (page) => {
      const panel = page.getElementById('pages-panel');
      panel.clientHeight = 600;
      initThumbnails(viewer as unknown as Viewer);
      await Bun.sleep(FRAME_PAUSE_MS);
      isOpen = false;
      emitLayout();
      await Bun.sleep(FRAME_PAUSE_MS);
      currentPage = 499;
      emitScroll();
      isOpen = true;
      emitLayout();
      await Bun.sleep(FRAME_PAUSE_MS);
      expect(panel.scrollTop).toBe(scrollToShowThumbnail(499, 0, 600));
      expect(panel.scrollTop).toBeGreaterThan(0);
      panel.scrollTop = 0;
      emitLayout();
      await Bun.sleep(FRAME_PAUSE_MS);
      expect(panel.scrollTop).toBe(0);
    });
  });
});
