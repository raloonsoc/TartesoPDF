import { describe, expect, test } from 'bun:test';
import { MAX_CHAPTERS, chapterSegments, chooseChapters } from '../viewer/client/chapter-rail.ts';
import type { OutlineEntryData } from '../viewer/client/links-model.ts';
import { parsePageNumber } from '../viewer/client/page-control.ts';
import { resultMarks } from '../viewer/client/search-results-view.ts';
import { buildPageLayout, type PageGlyphInput, searchPage } from '../viewer/client/text-layout.ts';
import { matchSnippet } from '../viewer/client/text-snippet.ts';
import {
  thumbnailGridHeight,
  thumbnailPosition,
  visibleThumbnails,
} from '../viewer/client/thumbnail-grid.ts';
import { ThumbnailQueue } from '../viewer/client/thumbnail-queue.ts';

function entry(title: string, children: readonly OutlineEntryData[] = []): OutlineEntryData {
  return {
    title,
    destination: { pageIndex: 0, left: undefined, top: undefined, zoom: undefined },
    children,
  };
}

function lineOf(text: string, y: number): PageGlyphInput[] {
  return [...text].map((char, index) => ({ text: char, x: index * 6, y, width: 6, height: 10 }));
}

function snippetOf(lines: readonly string[], query: string): readonly string[] {
  const layout = buildPageLayout(lines.flatMap((line, index) => lineOf(line, 700 - index * 14)));
  const match = searchPage(layout, query)[0];
  if (match === undefined) throw new Error('Falta el resultado');
  const { before, hit, after } = matchSnippet(layout, match);
  return [before, hit, after];
}

describe('miniaturas del visor', () => {
  test('un documento de 10.000 páginas solo monta las que caben y su margen', () => {
    const range = visibleThumbnails(500_000, 700, 10_000);
    expect(range.end - range.start).toBeLessThanOrEqual(16);
    const first = thumbnailPosition(range.start);
    const last = thumbnailPosition(range.end - 1);
    expect(first.top).toBeLessThanOrEqual(500_000);
    expect(last.top).toBeGreaterThanOrEqual(500_700 - 200);
  });

  test('no se sale del documento por ninguno de los extremos', () => {
    expect(visibleThumbnails(-50, 700, 3)).toEqual({ start: 0, end: 3 });
    expect(visibleThumbnails(1e9, 700, 3).end).toBe(3);
    expect(visibleThumbnails(0, 700, 0)).toEqual({ start: 0, end: 0 });
  });

  test('coloca dos por fila y la altura alcanza a la última', () => {
    expect(thumbnailPosition(0).top).toBe(thumbnailPosition(1).top);
    expect(thumbnailPosition(1).left).toBeGreaterThan(thumbnailPosition(0).left);
    expect(thumbnailPosition(2).top).toBeGreaterThan(thumbnailPosition(1).top);
    expect(thumbnailGridHeight(3)).toBeGreaterThan(thumbnailPosition(2).top);
  });

  test('no pide ninguna mientras la lectura espera y después las pide de una en una', async () => {
    const requested: number[] = [];
    const finish: (() => void)[] = [];
    let readingDone = (): void => {};
    const reading = new Promise<void>((resolve) => {
      readingDone = resolve;
    });
    const queue = new ThumbnailQueue({
      whenReadingIdle: () => reading,
      draw: (page) => {
        requested.push(page);
        return new Promise((resolve) => {
          finish.push(() => resolve());
        });
      },
    });
    queue.want([4, 5, 6]);
    await Bun.sleep(1);
    expect(requested).toEqual([]);
    readingDone();
    await Bun.sleep(1);
    expect(requested).toEqual([4]);
    finish.shift()?.();
    await Bun.sleep(1);
    expect(requested).toEqual([4, 5]);
  });

  test('deja de pedir las que ya no se ven y no repite las que fallan', async () => {
    const requested: number[] = [];
    let release = (): void => {};
    const queue = new ThumbnailQueue({
      whenReadingIdle: () => Promise.resolve(),
      draw: (page) => {
        requested.push(page);
        if (page === 9) return Promise.reject(new Error('Página rota'));
        return new Promise((resolve) => {
          release = () => resolve();
        });
      },
    });
    queue.want([1, 2, 3]);
    await Bun.sleep(1);
    queue.want([9]);
    release();
    await Bun.sleep(1);
    expect(requested).toEqual([1, 9]);
    queue.want([9]);
    await Bun.sleep(1);
    expect(requested).toEqual([1, 9]);
  });

  test('al cerrarse cancela la que está en curso', async () => {
    let signal: AbortSignal | undefined;
    const queue = new ThumbnailQueue({
      whenReadingIdle: () => Promise.resolve(),
      draw: (_page, abort) => {
        signal = abort;
        return new Promise(() => {});
      },
    });
    queue.want([0]);
    await Bun.sleep(1);
    queue.dispose();
    expect(signal?.aborted).toBe(true);
  });
});

describe('carril de capítulos del visor', () => {
  test('usa el nivel más profundo que cabe', () => {
    const tree = [entry('Libro', [entry('Uno', [entry('Uno.A')]), entry('Dos')])];
    expect(chooseChapters(tree).map(({ title }) => title)).toEqual([
      'Libro',
      'Uno',
      'Uno.A',
      'Dos',
    ]);
  });

  test('un índice enorme se queda en el nivel que cabe', () => {
    const many = Array.from({ length: 2000 }, (_, index) => entry(`Apartado ${index}`));
    const tree = [entry('Uno', many), entry('Dos')];
    expect(chooseChapters(tree).map(({ title }) => title)).toEqual(['Uno', 'Dos']);
    expect(chooseChapters(many)).toEqual([]);
    expect(MAX_CHAPTERS).toBeLessThanOrEqual(100);
  });

  test('cada tramo llega hasta el siguiente y el último, hasta el final', () => {
    expect(chapterSegments([0, 250, 500], 1000)).toEqual([
      { index: 0, start: 0, end: 0.25 },
      { index: 1, start: 0.25, end: 0.5 },
      { index: 2, start: 0.5, end: 1 },
    ]);
  });

  test('ordena los tramos y omite los que no tienen destino o repiten lugar', () => {
    expect(chapterSegments([500, undefined, 0, 500], 1000)).toEqual([
      { index: 2, start: 0, end: 0.5 },
      { index: 0, start: 0.5, end: 1 },
    ]);
    expect(chapterSegments([10], 0)).toEqual([]);
  });
});

describe('resultados de la búsqueda del visor', () => {
  test('enseña el resultado con sus tildes y mayúsculas y lo que lo rodea', () => {
    expect(snippetOf(['Las casas del Turuñuelo ardieron'], 'turuñuelo')).toEqual([
      'Las casas del ',
      'Turuñuelo',
      ' ardieron',
    ]);
  });

  test('une las líneas y las palabras partidas con guion', () => {
    const [before, hit, after] = snippetOf(['Hallaron cinco relie-', 'ves en piedra'], 'relieves');
    expect(before).toBe('Hallaron cinco ');
    expect(hit).toBe('relieves');
    expect(after).toBe(' en piedra');
  });

  test('recorta el contexto de una línea larga', () => {
    const [before = '', , after = ''] = snippetOf(
      [`${'a '.repeat(200)}piedra${' b'.repeat(200)}`],
      'piedra',
    );
    expect(before.length).toBeLessThanOrEqual(40);
    expect(before.startsWith('…')).toBe(true);
    expect(after.length).toBeLessThanOrEqual(80);
    expect(after.endsWith('…')).toBe(true);
    const [longBefore = '', , longAfter = ''] = snippetOf(
      [`${'estela '.repeat(20)}piedra${' antigua'.repeat(20)}`],
      'piedra',
    );
    expect(longBefore).toStartWith('…estela ');
    expect(longAfter).toEndWith(' antigua…');
  });

  test('mil resultados dejan un número acotado de marcas en el carril', () => {
    const offsets = Array.from({ length: 1000 }, (_, index) => index * 10);
    const marks = resultMarks(offsets, 10_000);
    expect(marks.length).toBeLessThanOrEqual(400);
    expect(Math.min(...marks)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...marks)).toBeLessThanOrEqual(1);
  });
});

describe('ir a una página del visor', () => {
  test('acepta el número con o sin separador de miles', () => {
    expect(parsePageNumber('9999', 10_000)).toBe(9998);
    expect(parsePageNumber(' 9.999 ', 10_000)).toBe(9998);
    expect(parsePageNumber('1', 8)).toBe(0);
  });

  test('rechaza lo que no es una página del documento', () => {
    for (const text of ['', '0', '9', '-1', '2,5', 'tres', '1e3']) {
      expect(parsePageNumber(text, 8)).toBeUndefined();
    }
  });
});
