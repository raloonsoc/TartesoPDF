import { describe, expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import type { PageGeometry } from '../viewer/client/page-geometry.ts';
import { PageTextError, PageTextStore } from '../viewer/client/page-text-source.ts';
import { mergeSearchPageResults } from '../viewer/client/search-feature.ts';
import { mergePageResults } from '../viewer/client/search-results.ts';
import {
  buildPageLayout,
  highlightRects,
  type PageGlyphInput,
  type SearchMatch,
  searchPage,
  searchPageWithStatus,
} from '../viewer/client/text-layout.ts';
import { createViewerServer } from '../viewer/server.ts';
import { runText, truncateGlyphText } from '../viewer/worker-ops/text.ts';
import {
  BAR_GLYPH,
  buildDenseTextPdf,
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  SQUARE_GLYPH,
  TRIANGLE_GLYPH,
} from './text-fixtures.ts';

const BASE_FONT: EmbeddedFontSpec = {
  name: 'TextFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
  advances: [500, 900, 800, 700],
  cmaps: [
    {
      platform: 3,
      encoding: 1,
      format: 4,
      mappings: [
        [0x41, 1],
        [0x42, 2],
        [0x43, 3],
      ],
    },
  ],
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 32: 250, 65: 500, 66: 300, 67: 200 },
};

function glyph(text: string, x: number, y: number, width = 5): PageGlyphInput {
  return { text, x, y, width };
}

function textRun(text: string, x: number, y: number): PageGlyphInput[] {
  const glyphs: PageGlyphInput[] = [];
  let cursor = x;
  for (const char of text) {
    const width = char === ' ' ? 2.5 : 5;
    glyphs.push({ text: char, x: cursor, y, width });
    cursor += width;
  }
  return glyphs;
}

describe('maquetación del texto de una página', () => {
  test('encuentra una frase partida entre dos líneas', () => {
    const document = openDocument(
      buildTextPdf({
        fonts: [BASE_FONT],
        content: 'BT /F1 10 Tf 20 100 Td (la frase) Tj 0 -12 Td (partida entre lineas) Tj ET',
        mediaBox: '[0 0 300 400]',
      }),
    );
    const layout = buildPageLayout(document.pageText(0).glyphs);
    const matches = searchPage(layout, 'frase partida', 0);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.pageIndex).toBe(0);
    expect(matches[0]?.boxes.length).toBe(2);
    const [first, second] = matches[0]?.boxes ?? [];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first?.y).toBeGreaterThan(second?.y ?? 0);
  });

  test('encuentra una palabra escrita con ligadura y con mayúsculas', () => {
    const toUnicode = [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '1 begincodespacerange',
      '<00> <FF>',
      'endcodespacerange',
      '1 beginbfchar',
      '<41> <FB01>',
      'endbfchar',
      'endcmap',
      'end',
      'end',
    ].join('\n');
    const ligatureFont: EmbeddedFontSpec = { ...BASE_FONT, toUnicode };
    const document = openDocument(
      buildTextPdf({
        fonts: [ligatureFont],
        content: 'BT /F1 12 Tf 20 50 Td (A) Tj ET',
        mediaBox: '[0 0 300 400]',
      }),
    );
    const glyphs = document.pageText(0).glyphs;
    expect(glyphs.map((item) => item.text)).toEqual(['ﬁ']);
    const layout = buildPageLayout(glyphs);
    expect(searchPage(layout, 'fi', 0)).toHaveLength(1);
    expect(searchPage(layout, 'FI', 0)).toHaveLength(1);
    expect(searchPage(layout, 'ﬁ', 0)).toHaveLength(1);
  });

  test('deduce el espacio por la distancia entre palabras y respeta columnas', () => {
    const glyphs: PageGlyphInput[] = [
      glyph('h', 20, 200),
      glyph('o', 25, 200),
      glyph('l', 30, 200),
      glyph('a', 35, 200),
      glyph('m', 50, 200),
      glyph('u', 55, 200),
      glyph('n', 60, 200),
      glyph('d', 65, 200),
      glyph('o', 70, 200),
      glyph('i', 20, 180),
      glyph('z', 25, 180),
      glyph('q', 30, 180),
      glyph('d', 35, 180),
      glyph('d', 200, 200),
      glyph('e', 205, 200),
      glyph('r', 210, 200),
      glyph('e', 215, 200),
      glyph('c', 200, 180),
      glyph('h', 205, 180),
      glyph('a', 210, 180),
    ];
    const layout = buildPageLayout(glyphs);
    expect(layout.lines.length).toBe(4);
    expect(layout.lines[0]?.text).toBe('hola mundo');
    expect(layout.lines[1]?.text).toBe('izqd');
    expect(layout.lines[2]?.text).toBe('dere');
    expect(layout.lines[3]?.text).toBe('cha');
    expect(searchPage(layout, 'hola mundo', 0)).toHaveLength(1);
    expect(searchPage(layout, 'izqd dere', 0)).toHaveLength(1);
    expect(searchPage(layout, 'hola mundo izqd dere', 0)).toHaveLength(1);
    expect(searchPage(layout, 'no existe', 0)).toEqual([]);
  });

  test('lee columnas con un encabezado que cruza ambas de arriba abajo', () => {
    const header = 'ENCABEZADO QUE CRUZA LAS DOS COLUMNAS AQUI';
    const glyphs: PageGlyphInput[] = [
      ...textRun(header, 20, 300),
      ...textRun('izquierda uno', 20, 260),
      ...textRun('izquierda dos', 20, 240),
      ...textRun('derecha uno', 230, 260),
      ...textRun('derecha dos', 230, 240),
    ];
    const layout = buildPageLayout(glyphs);
    expect(layout.columns).toBe(2);
    expect(layout.lines.map((line) => line.text)).toEqual([
      header,
      'izquierda uno',
      'izquierda dos',
      'derecha uno',
      'derecha dos',
    ]);
    expect(layout.lines[0]?.columnIndex).toBe(-1);
    expect(searchPage(layout, 'izquierda uno izquierda dos derecha uno', 0)).toHaveLength(1);
    expect(searchPage(layout, 'encabezado que cruza', 0)).toHaveLength(1);
  });

  test('coloca las superposiciones con CropBox, rotación y UserUnit sin cambiar el orden', () => {
    const glyphs: PageGlyphInput[] = [...textRun('hola', 30, 40), ...textRun('mundo', 30, 30)];
    const layout = buildPageLayout(glyphs);
    const before = searchPage(layout, 'hola mundo', 0);
    expect(before).toHaveLength(1);
    const geometry: PageGeometry = {
      cropBox: { left: 20, bottom: 10, right: 120, top: 60 },
      rotation: 90,
      userUnit: 2,
    };
    const match = before[0];
    if (match === undefined) throw new Error('Falta la coincidencia');
    const rects = highlightRects(geometry, match.boxes);
    expect(rects).toHaveLength(2);
    const firstBox = match.boxes[0];
    if (firstBox === undefined) throw new Error('Falta el recuadro');
    const expected = rects[0];
    if (expected === undefined) throw new Error('Falta el recuadro girado');
    expect(expected.left).toBeCloseTo((firstBox.y - 10) / 50, 5);
    expect(expected.top).toBeCloseTo((firstBox.x - 20) / 100, 5);
    expect(expected.right).toBeCloseTo((firstBox.y + firstBox.height - 10) / 50, 5);
    expect(expected.bottom).toBeCloseTo((firstBox.x + firstBox.width - 20) / 100, 5);
    const unrotated: PageGeometry = {
      cropBox: { left: 0, bottom: 0, right: 100, top: 50 },
      rotation: 0,
      userUnit: 2,
    };
    const plain = highlightRects(unrotated, [{ x: 50, y: 20, width: 10, height: 5 }]);
    const plainRect = plain[0];
    if (plainRect === undefined) throw new Error('Falta el recuadro sin girar');
    expect(plainRect.left).toBeCloseTo(0.5, 5);
    expect(plainRect.top).toBeCloseTo(0.5, 5);
    expect(plainRect.right).toBeCloseTo(0.6, 5);
    expect(plainRect.bottom).toBeCloseTo(0.6, 5);
    expect(searchPage(layout, 'hola mundo', 0)).toEqual(before);
  });

  test('agrupa jamo coreanos separados en una misma sílaba', () => {
    const layout = buildPageLayout(textRun('\u1100\u1161', 20, 100));
    expect(layout.searchText).toBe('가');
    expect(searchPage(layout, '가', 0)).toHaveLength(1);
    const refs = layout.searchMap[0];
    expect(new Set(refs?.map((reference) => reference.glyphIndex) ?? []).size).toBe(2);
  });

  test('cuenta cada espacio una vez y cabe justo en el presupuesto', () => {
    const glyphs: PageGlyphInput[] = [...'a b c'].map((text, index) => ({
      text,
      x: 5 * index,
      y: 100,
      width: 5,
    }));
    for (const cap of [0, 1, 2, 3, 4, 5, 6]) {
      const layout = buildPageLayout(glyphs, { maxSearchChars: cap });
      expect(layout.searchText.length).toBeLessThanOrEqual(cap);
      expect(layout.searchMap.length).toBe(layout.searchText.length);
    }
    const exact = buildPageLayout(glyphs, { maxSearchChars: 5 });
    expect(exact.searchText).toBe('a b c');
    expect(exact.truncated).toBe(false);
    const roomy = buildPageLayout(glyphs, { maxSearchChars: 6 });
    expect(roomy.searchText).toBe('a b c');
    expect(roomy.truncated).toBe(false);
    const short = buildPageLayout(glyphs, { maxSearchChars: 4 });
    expect(short.searchText).toBe('a b');
    expect(short.truncated).toBe(true);
    expect(short.searchMap.length).toBe(short.searchText.length);
  });

  test('reserva el separador entre líneas al truncar para no unir palabras', () => {
    const glyphs: PageGlyphInput[] = [
      { text: 'hola', x: 0, y: 100, width: 20 },
      { text: 'mundo', x: 0, y: 80, width: 20 },
    ];
    const layout = buildPageLayout(glyphs, { maxSearchChars: 6 });
    expect(layout.searchText).toBe('hola m');
    expect(layout.truncated).toBe(true);
    expect(layout.searchMap.length).toBe(layout.searchText.length);
  });

  test('limita la expansión normalizada de U+FDFA antes de crear los arrays', () => {
    const glyphs: PageGlyphInput[] = Array.from({ length: 1000 }, (_, index) => ({
      text: '\uFDFA'.repeat(32),
      x: index * 5,
      y: 100,
      width: 5,
      height: 10,
    }));
    const layout = buildPageLayout(glyphs, { maxSearchChars: 1000 });
    expect(layout.truncated).toBe(true);
    expect(layout.searchText.length).toBeLessThanOrEqual(1000);
    expect(layout.searchMap.length).toBeLessThanOrEqual(1000);
    expect(layout.glyphs).toHaveLength(1000);
    expect(layout.searchMap[0]?.[0]?.glyphIndex).toBe(0);
  });

  test('con maxColumns 1 no divide el texto en columnas', () => {
    const glyphs: PageGlyphInput[] = [
      ...textRun('izquierda', 20, 200),
      ...textRun('segunda', 20, 180),
      ...textRun('derecha', 220, 200),
      ...textRun('otra', 220, 180),
    ];
    expect(buildPageLayout(glyphs).columns).toBe(2);
    const single = buildPageLayout(glyphs, { maxColumns: 1 });
    expect(single.columns).toBe(1);
    expect(single.glyphs).toHaveLength(glyphs.length);
  });

  test('agrupa una sílaba Hangul LV precompuesta seguida de jamo T', () => {
    const layout = buildPageLayout([
      { text: '가', x: 20, y: 100, width: 5 },
      { text: '\u11A8', x: 25, y: 100, width: 5 },
    ]);
    expect(layout.searchText).toBe('각');
    expect(searchPage(layout, '각', 0)).toHaveLength(1);
  });

  test('acota las columnas y usa búsqueda binaria con muchas columnas', () => {
    const glyphs: PageGlyphInput[] = Array.from({ length: 40_000 }, (_, index) => ({
      text: 'a',
      x: index * 20,
      y: 100,
      width: 5,
    }));
    const layout = buildPageLayout(glyphs);
    expect(layout.columns).toBeLessThanOrEqual(64);
    expect(layout.glyphs).toHaveLength(40_000);
  });

  test('no corta pares sustitutos al recortar el texto de un glifo', () => {
    expect(truncateGlyphText('a'.repeat(33))).toEqual({
      text: 'a'.repeat(32),
      truncated: true,
    });
    expect(truncateGlyphText('a'.repeat(32))).toEqual({
      text: 'a'.repeat(32),
      truncated: false,
    });
    const withEmoji = `${'a'.repeat(31)}😀`;
    expect(withEmoji.length).toBe(33);
    const cut = truncateGlyphText(withEmoji);
    expect(cut.truncated).toBe(true);
    expect(cut.text).toBe('a'.repeat(31));
  });

  test('agrupa veinte mil glifos sin coste cuadrático', () => {
    const glyphs: PageGlyphInput[] = [];
    for (let line = 0; line < 10_000; line += 1) {
      const y = 100_000 - line * 12;
      glyphs.push(glyph('a', 20, y), glyph('b', 25, y));
    }
    const layout = buildPageLayout(glyphs);
    expect(layout.lines).toHaveLength(10_000);
    expect(layout.lines[0]?.text).toBe('ab');
    expect(layout.lines[9_999]?.text).toBe('ab');
  });

  test('normaliza las marcas combinantes entre glifos distintos', () => {
    const glyphs = textRun('cafe\u0301', 20, 100);
    const layout = buildPageLayout(glyphs);
    expect(layout.searchText).toBe('café');
    expect(searchPage(layout, 'café', 0)).toHaveLength(1);
    expect(searchPage(layout, 'cafe\u0301', 0)).toHaveLength(1);
    const mark = layout.searchMap[3];
    expect(mark?.map((reference) => reference.glyphIndex)).toEqual([3, 4]);
  });

  test('trata todas las formas de sigma como equivalentes al buscar', () => {
    const uppercase = buildPageLayout(textRun('ΟΣ', 20, 100));
    expect(uppercase.searchText).toBe('οσ');
    for (const query of ['ΟΣ', 'ος', 'οσ', 'Σ', 'σ', 'ς']) {
      expect(searchPage(uppercase, query, 0)).toHaveLength(1);
    }
    const final = searchPage(uppercase, 'ς', 0)[0];
    expect(final?.start).toBe(1);
    expect(final?.boxes).toHaveLength(1);
    expect(final?.boxes[0]?.x).toBe(25);
    expect(uppercase.searchMap[1]?.map((reference) => reference.glyphIndex)).toEqual([1]);
    const lowercase = buildPageLayout(textRun('οσ', 20, 100));
    expect(lowercase.searchText).toBe('οσ');
    for (const query of ['ΟΣ', 'ος', 'οσ']) {
      expect(searchPage(lowercase, query, 0)).toHaveLength(1);
    }
  });

  test('lee el texto girado en el orden de su línea base', () => {
    const document = openDocument(
      buildTextPdf({
        fonts: [BASE_FONT],
        content: 'BT /F1 10 Tf 0 1 -1 0 50 50 Tm (ABC) Tj ET',
        mediaBox: '[0 0 300 400]',
      }),
    );
    const layout = buildPageLayout(document.pageText(0).glyphs);
    expect(layout.searchText).toBe('abc');
    const matches = searchPage(layout, 'ABC', 0);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.boxes).toHaveLength(1);
    expect(searchPage(layout, 'cba', 0)).toEqual([]);
  });

  test('señala cuándo una página supera el máximo de coincidencias', () => {
    const layout = buildPageLayout(textRun('ana '.repeat(501), 20, 100));
    const result = searchPageWithStatus(layout, 'ana', 0);
    expect(result.matches).toHaveLength(500);
    expect(result.truncated).toBe(true);
    const small = buildPageLayout(textRun('ana ana', 20, 100));
    expect(searchPageWithStatus(small, 'ana', 0).truncated).toBe(false);
  });

  test('encuentra todas las coincidencias solapadas', () => {
    const layout = buildPageLayout(textRun('banana', 20, 100));
    const matches = searchPage(layout, 'ana', 0);
    expect(matches).toHaveLength(2);
    expect(matches.map((match) => match.start)).toEqual([1, 3]);
  });

  test('une una palabra partida con guion al final de la línea', () => {
    const glyphs = [...textRun('docu-', 20, 100), ...textRun('mento', 20, 80)];
    const layout = buildPageLayout(glyphs);
    expect(layout.searchText).toBe('documento');
    expect(searchPage(layout, 'documento', 0)).toHaveLength(1);
  });

  test('acota la altura del resaltado al tamaño de letra', () => {
    const separated: PageGlyphInput[] = [
      ...textRun('arriba', 20, 1000),
      ...textRun('abajo', 20, 500),
    ];
    const withHeight = separated.map((item) => ({ ...item, height: 10 }));
    const sized = searchPage(buildPageLayout(withHeight), 'arriba abajo', 0);
    for (const box of sized[0]?.boxes ?? []) expect(box.height).toBeLessThanOrEqual(10);
    const estimated = searchPage(buildPageLayout(separated), 'arriba abajo', 0);
    for (const box of estimated[0]?.boxes ?? []) expect(box.height).toBeLessThanOrEqual(10);
  });

  test('acota alturas de glifo absurdas sin perjudicar títulos ni rotaciones', () => {
    const absurd = textRun('hola', 20, 100).map((item) => ({ ...item, height: 1e9 }));
    const absurdBoxes = searchPage(buildPageLayout(absurd), 'hola', 0)[0]?.boxes ?? [];
    expect(absurdBoxes.length).toBeGreaterThan(0);
    for (const box of absurdBoxes) {
      expect(box.height).toBeGreaterThan(0);
      expect(box.height).toBeLessThanOrEqual(100);
    }
    const derived = buildPageLayout([{ text: 'a', x: 20, y: 100, width: 1e9 }]);
    const derivedBox = derived.glyphs[0]?.box;
    expect(derivedBox?.height).toBeGreaterThan(0);
    expect(derivedBox?.height).toBeLessThanOrEqual(512);
    const title = textRun('TITULO', 20, 100).map((item) => ({ ...item, height: 72 }));
    const titleBox = buildPageLayout(title).glyphs[0]?.box;
    expect(titleBox?.height).toBeCloseTo(72, 5);
    const rotated = buildPageLayout([{ text: 'A', x: 50, y: 50, width: 5, height: 72, angle: 90 }]);
    const rotatedBox = rotated.glyphs[0]?.box;
    expect(rotatedBox?.width).toBeCloseTo(72, 5);
  });

  test('detiene la extracción tras el máximo de glifos pedido', () => {
    const document = openDocument(
      buildTextPdf({
        fonts: [BASE_FONT],
        content: 'BT /F1 10 Tf 20 50 Td (AAAAA) Tj ET',
        mediaBox: '[0 0 300 400]',
      }),
    );
    const limited = document.pageText(0, 3);
    expect(limited.glyphs).toHaveLength(3);
    expect(limited.truncated).toBe(true);
    expect(limited.completion.kind).toBe('complete');
    expect(document.pageText(0).truncated).toBe(false);
  });

  test('conserva completitud y geometría al leer la respuesta del texto', async () => {
    const store = new PageTextStore(async () => {
      return new Response(
        JSON.stringify({
          page: 0,
          glyphs: [
            { text: 'a', x: 10, y: 20, width: 5, height: 12, angle: 90 },
            { text: 'b', x: 15, y: 20, width: 5 },
          ],
          truncated: true,
          completion: 'partial',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }, 'documento');
    const text = await store.getPage(0);
    expect(text.truncated).toBe(true);
    expect(text.completion).toBe('partial');
    expect(text.glyphs[0]).toEqual({
      text: 'a',
      x: 10,
      y: 20,
      width: 5,
      height: 12,
      angle: 90,
    });
    expect(text.glyphs[1]?.height).toBeUndefined();
  });

  test('distingue mil coincidencias exactas de más de mil', () => {
    const match = (pageIndex: number, start: number): SearchMatch => ({
      pageIndex,
      start,
      length: 1,
      boxes: [],
    });
    const first = Array.from({ length: 500 }, (_, index) => match(0, index));
    const second = Array.from({ length: 500 }, (_, index) => match(1, index));
    const firstPage = mergePageResults(0, first, 1000);
    expect(firstPage.accepted).toHaveLength(500);
    expect(firstPage.truncated).toBe(false);
    const secondPage = mergePageResults(500, second, 1000);
    expect(secondPage.accepted).toHaveLength(500);
    expect(secondPage.truncated).toBe(false);
    const extra = mergePageResults(1000, [match(2, 0)], 1000);
    expect(extra.accepted).toEqual([]);
    expect(extra.truncated).toBe(true);
  });

  test('con 501 coincidencias en la primera página avisa del recorte y sigue en las siguientes', () => {
    const match = (pageIndex: number, start: number): SearchMatch => ({
      pageIndex,
      start,
      length: 1,
      boxes: [],
    });
    const pageFrom = (pageIndex: number, count: number) => ({
      matches: Array.from({ length: Math.min(count, 500) }, (_, index) => match(pageIndex, index)),
      truncated: count > 500,
    });
    const pages = [pageFrom(0, 501), pageFrom(1, 2), pageFrom(2, 1)];
    let results: SearchMatch[] = [];
    let pageTruncated = false;
    let globalTruncated = false;
    let visited = 0;
    for (const pageResult of pages) {
      visited += 1;
      const update = mergeSearchPageResults(results, pageResult, 1000);
      results = [...results, ...update.accepted];
      pageTruncated = pageTruncated || update.pageTruncated;
      globalTruncated = globalTruncated || update.globalTruncated;
      if (update.stop) break;
    }
    expect(visited).toBe(3);
    expect(results).toHaveLength(503);
    expect(pageTruncated).toBe(true);
    expect(globalTruncated).toBe(false);
  });

  test('mil coincidencias exactas no se marcan como recortadas y la mil uno sí', () => {
    const match = (pageIndex: number, start: number): SearchMatch => ({
      pageIndex,
      start,
      length: 1,
      boxes: [],
    });
    const pageFrom = (pageIndex: number, count: number) => ({
      matches: Array.from({ length: count }, (_, index) => match(pageIndex, index)),
      truncated: false,
    });
    const exact = [pageFrom(0, 500), pageFrom(1, 500), pageFrom(2, 0)];
    const mixed = mergeSearchPageResults(pageFrom(0, 500).matches, pageFrom(1, 500), 1000, true);
    expect(mixed.globalTruncated).toBe(true);
    expect(mixed.stop).toBe(true);
    let exactResults: SearchMatch[] = [];
    let exactGlobal = false;
    let exactPage = false;
    for (const pageResult of exact) {
      const update = mergeSearchPageResults(exactResults, pageResult, 1000);
      exactResults = [...exactResults, ...update.accepted];
      exactGlobal = exactGlobal || update.globalTruncated;
      exactPage = exactPage || update.pageTruncated;
    }
    expect(exactResults).toHaveLength(1000);
    expect(exactGlobal).toBe(false);
    expect(exactPage).toBe(false);

    const extra = [pageFrom(0, 500), pageFrom(1, 500), pageFrom(2, 1)];
    let extraResults: SearchMatch[] = [];
    let extraGlobal = false;
    let stoppedAt = 0;
    for (const pageResult of extra) {
      stoppedAt += 1;
      const update = mergeSearchPageResults(extraResults, pageResult, 1000);
      extraResults = [...extraResults, ...update.accepted];
      extraGlobal = extraGlobal || update.globalTruncated;
      if (update.stop) break;
    }
    expect(extraResults).toHaveLength(1000);
    expect(extraGlobal).toBe(true);
    expect(stoppedAt).toBe(3);
  });

  test('reúne todos los bloques paginados y conserva el truncado final', async () => {
    const paths: string[] = [];
    const chunk = (glyphs: readonly unknown[], nextCursor: number | null, truncated = false) =>
      new Response(
        JSON.stringify({
          page: 0,
          glyphs,
          truncated,
          completion: truncated ? 'partial' : 'complete',
          nextCursor,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const glyph = (text: string) => ({ text, x: 1, y: 1, width: 1 });
    const store = new PageTextStore(async (path) => {
      paths.push(path);
      if (!path.includes('cursor=')) {
        return chunk([glyph('h'), glyph('o')], 2);
      }
      if (path.includes('cursor=2')) {
        return chunk([glyph('l'), glyph('a')], 4);
      }
      return chunk([glyph('!')], null, true);
    }, 'documento');
    const text = await store.getPage(0);
    expect(paths).toEqual([
      '/api/documents/documento/text/0',
      '/api/documents/documento/text/0?cursor=2',
      '/api/documents/documento/text/0?cursor=4',
    ]);
    expect(text.glyphs.map((item) => item.text).join('')).toBe('hola!');
    expect(text.truncated).toBe(true);
    expect(text.completion).toBe('partial');
  });

  test('rechaza un cursor que no avanza sin repetir la petición', async () => {
    let calls = 0;
    const store = new PageTextStore(async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          page: 0,
          glyphs: [{ text: 'a', x: 1, y: 1, width: 1 }],
          truncated: false,
          completion: 'complete',
          nextCursor: 0,
        }),
        { status: 200 },
      );
    }, 'documento');
    await expect(store.getPage(0)).rejects.toBeInstanceOf(PageTextError);
    expect(calls).toBe(1);
  });

  test('acota el total de glifos de una página paginada y marca truncado', async () => {
    let calls = 0;
    const store = new PageTextStore(
      async (path) => {
        calls += 1;
        const cursor = path.includes('cursor=') ? Number(path.split('cursor=')[1]) : 0;
        return new Response(
          JSON.stringify({
            page: 0,
            glyphs: [{ text: 'a', x: cursor, y: 1, width: 1 }],
            truncated: false,
            completion: 'complete',
            nextCursor: cursor + 1,
          }),
          { status: 200 },
        );
      },
      'documento',
      { maxPageGlyphs: 5, maxGlyphs: 0 },
    );
    const text = await store.getPage(0);
    expect(text.glyphs).toHaveLength(5);
    expect(text.truncated).toBe(true);
    expect(calls).toBe(5);
  });

  test('aborta la paginación sin pedir más bloques', async () => {
    let calls = 0;
    const controller = new AbortController();
    const store = new PageTextStore(async (_path, signal) => {
      calls += 1;
      if (calls === 1) {
        controller.abort();
        return new Response(
          JSON.stringify({
            page: 0,
            glyphs: [{ text: 'a', x: 1, y: 1, width: 1 }],
            truncated: false,
            completion: 'complete',
            nextCursor: 1,
          }),
          { status: 200 },
        );
      }
      expect(signal?.aborted).toBe(true);
      throw new Error('No se debe pedir otro bloque');
    }, 'documento');
    await expect(store.getPage(0, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(calls).toBe(1);
  });

  test('limita los bytes totales de una página paginada', async () => {
    const store = new PageTextStore(
      async (path) => {
        const cursor = path.includes('cursor=') ? Number(path.split('cursor=')[1]) : 0;
        return new Response(
          JSON.stringify({
            page: 0,
            glyphs: [{ text: 'a'.repeat(32), x: cursor, y: 1, width: 1 }],
            truncated: false,
            completion: 'complete',
            nextCursor: cursor + 1,
          }),
          { status: 200 },
        );
      },
      'documento',
      { maxPageBytes: 500, maxPageGlyphs: 100, maxGlyphs: 0 },
    );
    const text = await store.getPage(0);
    expect(text.glyphs.length).toBeGreaterThan(0);
    expect(text.glyphs.length).toBeLessThan(5);
    expect(text.truncated).toBe(true);
  });

  test('limita la caché de texto por número de glifos', async () => {
    const requested: number[] = [];
    const responsePage = (page: number, count: number) => {
      const glyphs = Array.from({ length: count }, (_, index) => ({
        text: 'a',
        x: index * 5,
        y: 10,
        width: 5,
      }));
      return new Response(JSON.stringify({ page, glyphs, truncated: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const store = new PageTextStore(
      async (path) => {
        const page = Number(path.split('/').pop());
        requested.push(page);
        return responsePage(page, page === 9 ? 100 : 4);
      },
      'documento',
      { maxGlyphs: 10, maxPages: 10 },
    );
    await store.getPage(0);
    await store.getPage(1);
    expect(store.size).toBe(2);
    expect(store.cachedGlyphs).toBe(8);
    await store.getPage(2);
    expect(store.size).toBe(2);
    expect(store.cachedGlyphs).toBe(8);
    await store.getPage(0);
    expect(requested.filter((page) => page === 0)).toHaveLength(2);
    const big = await store.getPage(9);
    expect(big.glyphs).toHaveLength(100);
    expect(store.size).toBe(2);
    expect(store.cachedGlyphs).toBe(8);
    store.clear();
    expect(store.size).toBe(0);
    expect(store.cachedGlyphs).toBe(0);
  });
});

describe('transporte paginado del texto', () => {
  test('trocea el texto denso en bloques de 256 KiB reutilizando la extracción', () => {
    const glyphs = Array.from({ length: 3000 }, (_, index) => ({
      text: 'abcdefghijklmnopqrstuvwxyzabcdef',
      x: index,
      y: 10,
      width: 5,
      height: 10,
      angle: 0,
    }));
    let extractions = 0;
    const source = {
      pageText(_page: number, _maxGlyphs?: number) {
        extractions += 1;
        return {
          glyphs,
          completion: { kind: 'complete' as const },
          truncated: false,
        };
      },
    };
    const encoder = new TextEncoder();
    let cursor = 0;
    let chunks = 0;
    let totalGlyphs = 0;
    while (chunks < 100) {
      const chunk = runText(source, { page: 0, cursor });
      expect(encoder.encode(chunk.body).byteLength).toBeLessThanOrEqual(256 * 1024);
      const parsed = JSON.parse(chunk.body) as {
        page: number;
        glyphs: readonly unknown[];
        truncated: boolean;
        completion: string;
        nextCursor: number | null;
      };
      expect(parsed.page).toBe(0);
      expect(parsed.truncated).toBe(false);
      expect(parsed.completion).toBe('complete');
      totalGlyphs += parsed.glyphs.length;
      chunks += 1;
      if (parsed.nextCursor === null) break;
      expect(parsed.nextCursor).toBeGreaterThan(cursor);
      cursor = parsed.nextCursor;
    }
    expect(extractions).toBe(1);
    expect(chunks).toBeGreaterThan(1);
    expect(totalGlyphs).toBe(3000);
    expect(() => runText(source, { page: 0, cursor: 3001 })).toThrow();
  });

  test('acota la caché de páginas del trabajador por antigüedad', () => {
    const extracted: number[] = [];
    const source = {
      pageText(page: number) {
        extracted.push(page);
        return {
          glyphs: [{ text: 'a', x: 1, y: 1, width: 1, height: 1, angle: 0 }],
          completion: { kind: 'complete' as const },
          truncated: false,
        };
      },
    };
    for (let page = 0; page < 5; page += 1) runText(source, { page, cursor: 0 });
    runText(source, { page: 0, cursor: 0 });
    expect(extracted.filter((page) => page === 0)).toHaveLength(2);
  });

  test('el servidor transporta los 50.001 glifos y encuentra hola al final', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: {
          'X-Tarteso-Token': server.token,
          Origin: server.origin,
          'Content-Type': 'application/pdf',
        },
        body: buildDenseTextPdf(),
      });
      expect(upload.status).toBe(200);
      const { id } = (await upload.json()) as { id: string };
      let requests = 0;
      let maxBytes = 0;
      const encoder = new TextEncoder();
      const store = new PageTextStore(async (path, signal) => {
        requests += 1;
        const response = await fetch(`${server.origin}${path}`, {
          headers: { 'X-Tarteso-Token': server.token },
          ...(signal !== undefined ? { signal } : {}),
        });
        const body = await response.clone().text();
        maxBytes = Math.max(maxBytes, encoder.encode(body).byteLength);
        return response;
      }, id);
      const text = await store.getPage(0);
      expect(requests).toBeGreaterThan(1);
      expect(maxBytes).toBeLessThanOrEqual(256 * 1024);
      expect(text.truncated).toBe(false);
      expect(text.glyphs).toHaveLength(50_001);
      expect(
        text.glyphs
          .slice(-10)
          .map((glyph) => glyph.text)
          .join(''),
      ).toBe('hola mundo');
      const layout = buildPageLayout(text.glyphs);
      expect(layout.truncated).toBe(false);
      expect(searchPage(layout, 'hola', 0)).toHaveLength(1);
    } finally {
      server.stop();
    }
  }, 30_000);
});

describe('ruta de texto del visor', () => {
  test('devuelve los glifos de una página y exige token', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const pdf = buildTextPdf({
        fonts: [BASE_FONT],
        content: 'BT /F1 12 Tf 20 50 Td (Hola) Tj ET',
        mediaBox: '[0 0 300 400]',
      });
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: {
          'X-Tarteso-Token': server.token,
          Origin: server.origin,
          'Content-Type': 'application/pdf',
        },
        body: pdf,
      });
      expect(upload.status).toBe(200);
      const summary = (await upload.json()) as { id: string };
      const withoutToken = await fetch(`${server.origin}/api/documents/${summary.id}/text/0`);
      expect(withoutToken.status).toBe(401);
      const text = await fetch(`${server.origin}/api/documents/${summary.id}/text/0`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(text.status).toBe(200);
      const body = (await text.json()) as {
        page: number;
        glyphs: readonly {
          text: string | null;
          x: number;
          y: number;
          width: number;
          height: number;
          angle: number;
        }[];
        truncated: boolean;
        completion: string;
      };
      expect(body.page).toBe(0);
      expect(body.truncated).toBe(false);
      expect(body.completion).toBe('complete');
      expect(body.glyphs.map((item) => item.text)).toEqual(['H', 'o', 'l', 'a']);
      expect(body.glyphs[0]?.height).toBe(12);
      expect(body.glyphs[0]?.angle).toBe(0);
      const missing = await fetch(`${server.origin}/api/documents/${summary.id}/text/9`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(missing.status).toBe(404);
      const html = await (await fetch(`${server.origin}/`)).text();
      expect(html).toContain('/app/search-feature.ts');
      const script = await fetch(`${server.origin}/app/search-feature.ts`);
      expect(script.status).toBe(200);
      const style = await fetch(`${server.origin}/styles/search.css`);
      expect(style.status).toBe(200);
    } finally {
      server.stop();
    }
  });

  test('propaga el recorte de texto de glifo y limita los bytes de la respuesta', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const upload = async (bytes: Uint8Array): Promise<string> => {
        const response = await fetch(`${server.origin}/api/documents`, {
          method: 'POST',
          headers: {
            'X-Tarteso-Token': server.token,
            Origin: server.origin,
            'Content-Type': 'application/pdf',
          },
          body: bytes,
        });
        expect(response.status).toBe(200);
        return ((await response.json()) as { id: string }).id;
      };
      const longHex = '0041'.repeat(33);
      const longTextPdf = buildTextPdf({
        fonts: [
          {
            ...BASE_FONT,
            toUnicode: [
              '/CIDInit /ProcSet findresource begin',
              '12 dict begin',
              'begincmap',
              '1 begincodespacerange',
              '<00> <FF>',
              'endcodespacerange',
              '1 beginbfchar',
              `<41> <${longHex}>`,
              'endbfchar',
              'endcmap',
              'end',
              'end',
            ].join('\n'),
          },
        ],
        content: 'BT /F1 10 Tf 20 100 Td (A) Tj ET',
        mediaBox: '[0 0 300 400]',
      });
      const longId = await upload(longTextPdf);
      const longResponse = await fetch(`${server.origin}/api/documents/${longId}/text/0`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(longResponse.status).toBe(200);
      const longBody = (await longResponse.json()) as {
        glyphs: readonly { text: string }[];
        truncated: boolean;
      };
      expect(longBody.truncated).toBe(true);
      expect(longBody.glyphs[0]?.text).toBe('A'.repeat(32));
      const manyId = await upload(
        buildTextPdf({
          fonts: [BASE_FONT],
          content: `BT /F1 10 Tf 20 100 Td (${'A'.repeat(10_000)}) Tj ET`,
          mediaBox: '[0 0 300 400]',
        }),
      );
      const manyResponse = await fetch(`${server.origin}/api/documents/${manyId}/text/0`, {
        headers: { 'X-Tarteso-token': server.token },
      });
      expect(manyResponse.status).toBe(200);
      const raw = await manyResponse.text();
      expect(new TextEncoder().encode(raw).byteLength).toBeLessThanOrEqual(256 * 1024);
      const parsed = JSON.parse(raw) as {
        glyphs: readonly unknown[];
        truncated: boolean;
        nextCursor: number | null;
      };
      expect(parsed.truncated).toBe(false);
      expect(parsed.glyphs.length).toBeGreaterThan(0);
      expect(parsed.glyphs.length).toBeLessThan(10_000);
      expect(typeof parsed.nextCursor).toBe('number');
      expect(parsed.nextCursor).toBeGreaterThan(0);
    } finally {
      server.stop();
    }
  });
});
