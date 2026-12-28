import { describe, expect, test } from 'bun:test';
import type { RenderedPage } from '../viewer/client/api.ts';
import {
  buildStripLayout,
  clampZoom,
  CSS_PX_PER_POINT,
  currentPageForScroll,
  fitPageZoom,
  fitWidthZoom,
  MAX_ZOOM,
  MIN_ZOOM,
  PAGE_TOP_MARGIN,
  STAGE_PADDING,
  visiblePageRange,
} from '../viewer/client/layout.ts';
import { ByteLruCache } from '../viewer/client/page-cache.ts';
import { PageScheduler, type PageSource } from '../viewer/client/page-scheduler.ts';

const A4 = { widthPoints: 595, heightPoints: 842 };

function fakePage(page: number, side: number, bytes = 4): RenderedPage {
  return {
    page,
    side,
    width: 2,
    height: 2,
    widthPoints: 200,
    heightPoints: 300,
    geometry: {
      cropBox: { left: 0, bottom: 0, right: 200, top: 300 },
      rotation: 0,
      userUnit: 1,
    },
    pixels: new Uint8ClampedArray(bytes),
    renderMs: 1,
    partial: false,
    problemCount: 0,
  };
}

type Deferred = {
  readonly page: number;
  readonly side: number;
  readonly signal: AbortSignal;
  resolve(page: RenderedPage): void;
  reject(error: Error): void;
};

class ManualSource implements PageSource {
  readonly calls: Deferred[] = [];

  render(page: number, side: number, signal: AbortSignal): Promise<RenderedPage> {
    return new Promise<RenderedPage>((resolve, reject) => {
      const deferred: Deferred = { page, side, signal, resolve, reject };
      this.calls.push(deferred);
      signal.addEventListener('abort', () => {
        const error = new Error('Petición cancelada');
        error.name = 'AbortError';
        reject(error);
      });
    });
  }
}

class InstantSource implements PageSource {
  readonly calls: Deferred[] = [];
  readonly delayMs: number;
  private readonly bytes: number;

  constructor(delayMs = 0, bytes = 4) {
    this.delayMs = delayMs;
    this.bytes = bytes;
  }

  render(page: number, side: number, signal: AbortSignal): Promise<RenderedPage> {
    return new Promise<RenderedPage>((resolve, reject) => {
      const deferred: Deferred = { page, side, signal, resolve, reject };
      this.calls.push(deferred);
      const timer = setTimeout(() => resolve(fakePage(page, side, this.bytes)), this.delayMs);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        const error = new Error('Petición cancelada');
        error.name = 'AbortError';
        reject(error);
      });
    });
  }
}

async function tick(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 4));
}

describe('tira continua de páginas', () => {
  test('coloca cien páginas sin huecos, con hueco entre páginas y desplazamiento acotado', () => {
    const sizes = Array.from({ length: 100 }, () => A4);
    const layout = buildStripLayout(sizes, 1, 900);
    expect(layout.pages).toHaveLength(100);
    for (let index = 0; index < layout.pages.length; index += 1) {
      const page = layout.pages[index];
      const previous = layout.pages[index - 1];
      if (page === undefined) throw new Error('Falta página');
      expect(page.index).toBe(index);
      expect(page.width).toBeGreaterThan(0);
      expect(page.height).toBeGreaterThan(0);
      if (previous !== undefined) {
        expect(page.top).toBeCloseTo(previous.top + previous.height + layout.gap, 6);
      }
    }
    const last = layout.pages[99];
    if (last === undefined) throw new Error('Falta la última página');
    expect(layout.contentHeight).toBeGreaterThanOrEqual(last.top + last.height);
    expect(layout.contentWidth).toBeGreaterThanOrEqual(900);
    const start = visiblePageRange(layout, 0, 700);
    expect(start).toContain(0);
    const endScroll = layout.contentHeight - 700;
    const end = visiblePageRange(layout, endScroll, 700);
    expect(end).toContain(99);
    expect(end.at(-1)).toBe(99);
    for (const index of visiblePageRange(layout, layout.contentHeight / 2, 700)) {
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(100);
    }
  });

  test('el indicador y el salto usan la misma página también al 25 %', () => {
    const layout = buildStripLayout(
      Array.from({ length: 100 }, () => A4),
      0.25,
      900,
    );
    for (const pageIndex of [0, 1, 51, 52, 53, 98, 99]) {
      const page = layout.pages[pageIndex];
      if (page === undefined) throw new Error(`Falta la página ${pageIndex}`);
      const scrollTop = Math.max(0, page.top - PAGE_TOP_MARGIN);
      expect(currentPageForScroll(layout, scrollTop)).toBe(pageIndex);
    }
    expect(visiblePageRange(layout, 0, 700).length).toBeGreaterThan(1);
  });

  test('permite saltar a las últimas páginas con el desplazamiento acotado al 25 %', () => {
    const sizes = Array.from({ length: 100 }, () => ({ widthPoints: 200, heightPoints: 300 }));
    const viewportHeight = 700;
    const layout = buildStripLayout(sizes, 0.25, 900, viewportHeight);
    const maxScroll = Math.max(0, layout.contentHeight - viewportHeight);
    for (const pageIndex of [0, 97, 98, 99]) {
      const page = layout.pages[pageIndex];
      if (page === undefined) throw new Error('Falta página');
      const scrollTop = Math.min(maxScroll, Math.max(0, page.top - PAGE_TOP_MARGIN));
      expect(currentPageForScroll(layout, scrollTop)).toBe(pageIndex);
    }
    expect(visiblePageRange(layout, maxScroll, viewportHeight)).toContain(99);
  });

  test('limita el espacio final para alinear la última página sin dejar pantalla vacía', () => {
    const sizes = Array.from({ length: 100 }, () => ({ widthPoints: 200, heightPoints: 300 }));
    const viewportHeight = 700;
    const layout = buildStripLayout(sizes, 0.25, 900, viewportHeight);
    const last = layout.pages[99];
    if (last === undefined) throw new Error('Falta página');
    const maxScroll = layout.contentHeight - viewportHeight;
    expect(maxScroll).toBeCloseTo(last.top, 6);
    const visible = visiblePageRange(layout, maxScroll, viewportHeight);
    expect(visible).toContain(99);
    expect(visible).not.toHaveLength(0);
    expect(currentPageForScroll(layout, maxScroll)).toBe(99);
    const tall = buildStripLayout(sizes, 1, 900, 200);
    const tallLast = tall.pages[99];
    if (tallLast === undefined) throw new Error('Falta página');
    expect(tall.contentHeight).toBeCloseTo(tallLast.top + tallLast.height + STAGE_PADDING, 6);
    expect(visiblePageRange(tall, tall.contentHeight - 200, 200)).toContain(99);
  });

  test('reconoce la página pedida aunque el navegador redondee el desplazamiento', () => {
    const layout = buildStripLayout(
      Array.from({ length: 8 }, () => A4),
      1.21,
      1008,
    );
    for (const [pageIndex, page] of layout.pages.entries()) {
      const scrollTop = Math.floor(page.top - PAGE_TOP_MARGIN);
      expect(currentPageForScroll(layout, scrollTop)).toBe(pageIndex);
    }
  });

  test('acota el zoom y calcula el ajuste al ancho', () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
    expect(fitWidthZoom(900, A4.widthPoints)).toBeGreaterThan(0);
    const layout = buildStripLayout([A4], fitWidthZoom(900, A4.widthPoints), 900);
    const page = layout.pages[0];
    if (page === undefined) throw new Error('Falta página');
    expect(page.width).toBeLessThanOrEqual(900);
    expect(fitWidthZoom(900, A4.widthPoints)).toBeLessThan(MAX_ZOOM);
  });

  test('ajusta la página completa al ancho y al alto disponibles', () => {
    const zoom = fitPageZoom(900, 700, A4);
    const width = A4.widthPoints * CSS_PX_PER_POINT * zoom;
    const height = A4.heightPoints * CSS_PX_PER_POINT * zoom;
    expect(width).toBeLessThanOrEqual(900 - STAGE_PADDING * 2 + 0.01);
    expect(height).toBeLessThanOrEqual(700 - STAGE_PADDING * 2 + 0.01);
    expect(height).toBeCloseTo(700 - STAGE_PADDING * 2, 5);
    expect(fitPageZoom(900, 700, { widthPoints: 100_000, heightPoints: 100_000 })).toBe(MIN_ZOOM);
  });
});

describe('caché de páginas con memoria acotada', () => {
  test('descarta las páginas menos usadas y no supera el tope de bytes', () => {
    const evicted: number[] = [];
    const cache = new ByteLruCache<number, { readonly size: number }>(
      100,
      (value) => value.size,
      (key) => evicted.push(key),
    );
    for (let page = 0; page < 100; page += 1) {
      cache.set(page, { size: 10 });
    }
    expect(cache.bytes).toBeLessThanOrEqual(100);
    expect(cache.size).toBe(10);
    expect(cache.get(0)).toBeUndefined();
    expect(cache.get(99)).toBeDefined();
    cache.get(90);
    cache.set(1000, { size: 10 });
    expect(cache.get(91)).toBeUndefined();
    expect(cache.get(90)).toBeDefined();
    expect(evicted.length).toBeGreaterThanOrEqual(90);
    cache.set(2000, { size: 500 });
    expect(cache.bytes).toBeLessThanOrEqual(100);
    expect(cache.get(2000)).toBeUndefined();
  });
});

describe('planificador de dibujo de páginas', () => {
  test('muestra primero la vista previa y después la nítida', async () => {
    const source = new ManualSource();
    const cache = new ByteLruCache<number, RenderedPage>(1024, (page) => page.pixels.byteLength);
    const previews: number[] = [];
    const finals: number[] = [];
    const scheduler = new PageScheduler({
      source,
      cache,
      previewSide: 100,
      sharpDelayMs: 0,
      maxConcurrent: 1,
      onPreview: (page) => previews.push(page),
      onRendered: (page) => finals.push(page),
    });
    scheduler.update([{ page: 0, side: 400 }]);
    expect(source.calls.map((call) => [call.page, call.side])).toEqual([[0, 100]]);
    const preview = source.calls[0];
    if (preview === undefined) throw new Error('Falta la vista previa');
    preview.resolve(fakePage(0, 100));
    await tick();
    expect(previews).toEqual([0]);
    expect(finals).toEqual([]);
    const sharp = source.calls[1];
    if (sharp === undefined) throw new Error('Falta la página nítida');
    expect([sharp.page, sharp.side]).toEqual([0, 400]);
    sharp.resolve(fakePage(0, 400));
    await scheduler.whenIdle();
    expect(finals).toEqual([0]);
    expect(cache.get(0)?.side).toBe(400);
  });

  test('al saltar por cien páginas cancela lo obsoleto y no deja huecos al volver', async () => {
    const source = new ManualSource();
    const cache = new ByteLruCache<number, RenderedPage>(40, (page) => page.pixels.byteLength);
    const finals: number[] = [];
    const scheduler = new PageScheduler({
      source,
      cache,
      previewSide: 100,
      sharpDelayMs: 0,
      maxConcurrent: 1,
      onRendered: (page) => finals.push(page),
    });
    scheduler.update([{ page: 0, side: 400 }]);
    const first = source.calls[0];
    if (first === undefined) throw new Error('Falta la primera petición');
    for (let page = 1; page < 100; page += 1) {
      scheduler.update([{ page, side: 400 }]);
      const last = source.calls.at(-1);
      if (last === undefined) throw new Error('Falta la petición de la página');
      expect(last.page).toBe(page);
      expect(last.side).toBe(100);
    }
    expect(first.signal.aborted).toBe(true);
    const active = source.calls.filter((call) => !call.signal.aborted);
    expect(active.length).toBeLessThanOrEqual(1);
    const preview = source.calls.at(-1);
    if (preview === undefined) throw new Error('Falta la vista previa final');
    preview.resolve(fakePage(99, 100));
    await tick();
    const sharp = source.calls.at(-1);
    if (sharp === undefined || sharp.page !== 99 || sharp.side !== 400) {
      throw new Error('Falta la página nítida final');
    }
    expect(sharp.page).toBe(99);
    sharp.resolve(fakePage(99, 400));
    await scheduler.whenIdle();
    expect(finals).toEqual([99]);
    expect(cache.bytes).toBeLessThanOrEqual(40);

    scheduler.update([{ page: 0, side: 400 }]);
    const back = source.calls.at(-1);
    if (back === undefined) throw new Error('Falta volver a la página 0');
    expect(back.page).toBe(0);
    expect(back.side).toBe(100);
    back.resolve(fakePage(0, 100));
    await tick();
    const backSharp = source.calls.at(-1);
    if (backSharp === undefined) throw new Error('Falta la página nítida al volver');
    backSharp.resolve(fakePage(0, 400));
    await scheduler.whenIdle();
    expect(finals).toEqual([99, 0]);
  });

  test('limita las peticiones simultáneas y descarta el zoom obsoleto', async () => {
    const source = new ManualSource();
    const cache = new ByteLruCache<number, RenderedPage>(4096, (page) => page.pixels.byteLength);
    const finals: number[] = [];
    const scheduler = new PageScheduler({
      source,
      cache,
      previewSide: 100,
      sharpDelayMs: 0,
      maxConcurrent: 2,
      onRendered: (_page, rendered) => finals.push(rendered.side),
    });
    scheduler.update([
      { page: 0, side: 400 },
      { page: 1, side: 400 },
    ]);
    expect(source.calls.map((call) => call.page)).toEqual([0, 1]);
    scheduler.update([
      { page: 0, side: 800 },
      { page: 1, side: 400 },
    ]);
    expect(source.calls[0]?.signal.aborted).toBe(true);
    const callZero = source.calls.at(-1);
    if (callZero === undefined) throw new Error('Falta la petición de la página 0');
    expect([callZero.page, callZero.side]).toEqual([0, 100]);
    callZero.resolve(fakePage(0, 100));
    await tick();
    const sharpZero = source.calls.at(-1);
    if (sharpZero === undefined) throw new Error('Falta la página nítida de la página 0');
    expect([sharpZero.page, sharpZero.side]).toEqual([0, 800]);
    sharpZero.resolve(fakePage(0, 800));
    await tick();
    const previewOne = source.calls.find(
      (call) => call.page === 1 && call.side === 100 && !call.signal.aborted,
    );
    if (previewOne === undefined) throw new Error('Falta la vista previa de la página 1');
    previewOne.resolve(fakePage(1, 100));
    await tick();
    const sharpOne = source.calls.at(-1);
    if (sharpOne === undefined) throw new Error('Falta la página nítida de la página 1');
    expect([sharpOne.page, sharpOne.side]).toEqual([1, 400]);
    sharpOne.resolve(fakePage(1, 400));
    await scheduler.whenIdle();
    expect(finals).toEqual([800, 400]);
  });

  test('recorre cien páginas con otro planificador y no filtra memoria', async () => {
    const source = new InstantSource(0, 4);
    const cache = new ByteLruCache<number, RenderedPage>(16, (page) => page.pixels.byteLength);
    const rendered = new Set<number>();
    const scheduler = new PageScheduler({
      source,
      cache,
      previewSide: 100,
      sharpDelayMs: 0,
      maxConcurrent: 2,
      onRendered: (page) => rendered.add(page),
    });
    for (let page = 0; page < 100; page += 1) {
      scheduler.update([{ page, side: 100 }]);
      await scheduler.whenIdle();
    }
    expect(rendered.size).toBe(100);
    expect(cache.bytes).toBeLessThanOrEqual(16);
    expect(cache.size).toBeLessThanOrEqual(4);
    expect(source.calls.length).toBe(100);
  });

  test('con lado pequeño pide la página como final sin quedarse en vista previa', async () => {
    const source = new ManualSource();
    const cache = new ByteLruCache<number, RenderedPage>(1024, (page) => page.pixels.byteLength);
    const previews: number[] = [];
    const finals: number[] = [];
    const scheduler = new PageScheduler({
      source,
      cache,
      previewSide: 420,
      sharpDelayMs: 0,
      maxConcurrent: 1,
      onPreview: (page) => previews.push(page),
      onRendered: (page) => finals.push(page),
    });
    scheduler.update([{ page: 0, side: 120 }]);
    const call = source.calls[0];
    if (call === undefined) throw new Error('Falta la petición');
    expect([call.page, call.side]).toEqual([0, 120]);
    call.resolve(fakePage(0, 120));
    await scheduler.whenIdle();
    expect(previews).toEqual([]);
    expect(finals).toEqual([0]);
  });

  test('cuatro páginas de 3000 × 3000 con la caché llena llegan al reposo', async () => {
    const pixels = new Uint8ClampedArray(3000 * 3000 * 4);
    const calls: number[] = [];
    const source: PageSource = {
      render: (page, side) =>
        new Promise<RenderedPage>((resolve) => {
          calls.push(page);
          setTimeout(() => {
            resolve({
              ...fakePage(page, side),
              width: 3000,
              height: 3000,
              pixels,
            });
          }, 0);
        }),
    };
    const cache = new ByteLruCache<number, RenderedPage>(
      128 * 1024 * 1024,
      (page) => page.pixels.byteLength,
    );
    const painted = new Map<number, number>();
    const rendered: number[] = [];
    const scheduler = new PageScheduler({
      source,
      cache,
      previewSide: 3000,
      sharpDelayMs: 0,
      maxConcurrent: 2,
      paintedSide: (page) => painted.get(page),
      onRendered: (page, value) => {
        painted.set(page, value.side);
        rendered.push(page);
      },
    });
    try {
      scheduler.update([0, 1, 2, 3].map((page) => ({ page, side: 3000 })));
      const outcome = await Promise.race([
        scheduler.whenIdle().then(() => 'idle'),
        new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 200)),
      ]);
      expect(outcome).toBe('idle');
      expect(rendered.sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
      expect(calls.length).toBe(4);
      expect(cache.bytes).toBeLessThanOrEqual(128 * 1024 * 1024);
    } finally {
      scheduler.dispose();
    }
  });

  test('un error se notifica y se puede reintentar la página', async () => {
    const source = new ManualSource();
    const cache = new ByteLruCache<number, RenderedPage>(1024, (page) => page.pixels.byteLength);
    const errors: number[] = [];
    const rendered: number[] = [];
    const scheduler = new PageScheduler({
      source,
      cache,
      previewSide: 100,
      sharpDelayMs: 0,
      maxConcurrent: 1,
      onError: (page) => errors.push(page),
      onRendered: (page) => rendered.push(page),
    });
    scheduler.update([{ page: 0, side: 100 }]);
    const failed = source.calls[0];
    if (failed === undefined) throw new Error('Falta la petición');
    failed.reject(new Error('fallo'));
    await tick();
    expect(errors).toEqual([0]);
    scheduler.retry(0);
    const retried = source.calls[1];
    if (retried === undefined) throw new Error('Falta el reintento');
    retried.resolve(fakePage(0, 100));
    await scheduler.whenIdle();
    expect(rendered).toEqual([0]);
  });
});
