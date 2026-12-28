import { describe, expect, test } from 'bun:test';
import {
  buildPageLayout,
  buildSelectionLayout,
  type LayoutGlyph,
  type PageGlyphInput,
} from '../viewer/client/text-layout.ts';
import { PageTextStore } from '../viewer/client/page-text-source.ts';
import type { PageGeometry } from '../viewer/client/page-geometry.ts';
import {
  pointToSelectionPoint,
  selectionAnchorAt,
  selectionBetweenPoints,
  selectionBoxes,
  selectionDisplayRects,
  selectionText,
  wordSelectionAt,
} from '../viewer/client/selection.ts';
import { createViewerServer } from '../viewer/server.ts';
import { buildDenseTextPdf } from './text-fixtures.ts';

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

function twoColumns(): PageGlyphInput[] {
  return [
    ...textRun('columna izquierda', 20, 200),
    ...textRun('segunda linea', 20, 180),
    ...textRun('columna derecha', 220, 200),
    ...textRun('otra linea', 220, 180),
  ];
}

function centerOf(glyph: LayoutGlyph, side: 'left' | 'right'): { x: number; y: number } {
  const fraction = side === 'left' ? 0.2 : 0.8;
  return {
    x: glyph.box.x + glyph.box.width * fraction,
    y: glyph.box.y + glyph.box.height / 2,
  };
}

describe('selección de texto con el ratón', () => {
  test('la maquetación de selección no crea el índice de búsqueda', () => {
    const layout = buildSelectionLayout(twoColumns());
    expect(layout.glyphs.length).toBeGreaterThan(0);
    expect(layout.lines).toHaveLength(4);
    expect(layout.columns).toBe(2);
    expect(layout.searchText).toBe('');
    expect(layout.searchMap).toEqual([]);
    expect(layout.truncated).toBe(false);
  });

  test('copiar una columna no mezcla texto de la otra', () => {
    const layout = buildPageLayout(twoColumns());
    expect(layout.columns).toBe(2);
    const left = layout.glyphs.filter((glyph) => glyph.columnIndex === 0);
    const right = layout.glyphs.filter((glyph) => glyph.columnIndex === 1);
    expect(left.length).toBeGreaterThan(0);
    expect(right.length).toBeGreaterThan(0);
    const first = left[0];
    const last = left[left.length - 1];
    if (first === undefined || last === undefined) throw new Error('Falta columna izquierda');
    const range = selectionBetweenPoints(
      layout,
      0,
      centerOf(first, 'left'),
      centerOf(last, 'right'),
    );
    expect(range).toBeDefined();
    if (range === undefined) return;
    const text = selectionText(layout, range);
    expect(text).toBe('columna izquierda\nsegunda linea');
    expect(text).not.toContain('derecha');
    expect(text).not.toContain('otra');
    const boxes = selectionBoxes(layout, range);
    expect(boxes).toHaveLength(2);
    expect(boxes[0]?.y).toBeGreaterThan(boxes[1]?.y ?? 0);
  });

  test('copiar toda la página sigue el orden de lectura por columnas', () => {
    const layout = buildPageLayout(twoColumns());
    const first = layout.glyphs[0];
    const last = layout.glyphs[layout.glyphs.length - 1];
    if (first === undefined || last === undefined) throw new Error('Faltan glifos');
    const range = selectionBetweenPoints(
      layout,
      0,
      centerOf(first, 'left'),
      centerOf(last, 'right'),
    );
    if (range === undefined) throw new Error('Falta selección');
    expect(selectionText(layout, range)).toBe(
      'columna izquierda\nsegunda linea\ncolumna derecha\notra linea',
    );
  });

  test('invertir el arrastre da el mismo texto y respeta espacios deducidos', () => {
    const glyphs: PageGlyphInput[] = [
      { text: 'h', x: 20, y: 100, width: 5 },
      { text: 'o', x: 25, y: 100, width: 5 },
      { text: 'l', x: 30, y: 100, width: 5 },
      { text: 'a', x: 35, y: 100, width: 5 },
      { text: 'm', x: 50, y: 100, width: 5 },
      { text: 'u', x: 55, y: 100, width: 5 },
      { text: 'n', x: 60, y: 100, width: 5 },
      { text: 'd', x: 65, y: 100, width: 5 },
      { text: 'o', x: 70, y: 100, width: 5 },
    ];
    const layout = buildPageLayout(glyphs);
    const first = layout.glyphs[0];
    const last = layout.glyphs[layout.glyphs.length - 1];
    if (first === undefined || last === undefined) throw new Error('Faltan glifos');
    const forward = selectionBetweenPoints(
      layout,
      0,
      centerOf(first, 'left'),
      centerOf(last, 'right'),
    );
    const backward = selectionBetweenPoints(
      layout,
      0,
      centerOf(last, 'right'),
      centerOf(first, 'left'),
    );
    if (forward === undefined || backward === undefined) throw new Error('Falta selección');
    expect(selectionText(layout, forward)).toBe('hola mundo');
    expect(selectionText(layout, backward)).toBe('hola mundo');
    expect(selectionBoxes(layout, forward)).toHaveLength(1);
  });

  test('un inicio lejano al texto no selecciona glifos de otra línea', () => {
    const layout = buildSelectionLayout(textRun('hola mundo', 1, 1));
    const first = layout.glyphs[0];
    if (first === undefined) throw new Error('Falta glifo');
    const near = centerOf(first, 'left');
    expect(selectionAnchorAt(layout, 0, 20, 240)).toBeUndefined();
    expect(selectionBetweenPoints(layout, 0, { x: 20, y: 240 }, near)).toBeUndefined();
    expect(selectionAnchorAt(layout, 0, near.x, near.y)).toBeDefined();
  });

  test('doble clic selecciona una palabra y un punto suelto no selecciona nada', () => {
    const layout = buildPageLayout(twoColumns());
    const word = layout.glyphs[2];
    if (word === undefined) throw new Error('Falta glifo');
    const atCenter = {
      x: word.box.x + word.box.width / 2,
      y: word.box.y + word.box.height / 2,
    };
    const range = wordSelectionAt(layout, 0, atCenter.x, atCenter.y);
    expect(range).toBeDefined();
    if (range === undefined) return;
    expect(selectionText(layout, range)).toBe('columna');
    const point = pointToSelectionPoint(layout, 0, atCenter.x, atCenter.y);
    expect(point).toBeDefined();
    if (point === undefined) return;
    expect(selectionText(layout, { start: point, end: point })).toBe('');
  });

  test('separa un encabezado que cruza el canal entre dos columnas cortas', () => {
    const glyphs: PageGlyphInput[] = [
      ...textRun('linea', 0, 100),
      ...textRun('lineb', 0, 80),
      ...textRun('derec', 60, 100),
      ...textRun('deref', 60, 80),
      ...textRun('TITULO', 35, 120),
    ];
    const layout = buildPageLayout(glyphs);
    expect(layout.columns).toBe(2);
    const header = layout.lines.find((line) => line.text === 'TITULO');
    expect(header?.columnIndex).toBe(-1);
    const left = layout.glyphs.filter((glyph) => glyph.columnIndex === 0);
    const right = layout.glyphs.filter((glyph) => glyph.columnIndex === 1);
    const firstLeft = left[0];
    const lastLeft = left[left.length - 1];
    const firstRight = right[0];
    const lastRight = right[right.length - 1];
    if (
      firstLeft === undefined ||
      lastLeft === undefined ||
      firstRight === undefined ||
      lastRight === undefined
    ) {
      throw new Error('Faltan columnas');
    }
    const leftRange = selectionBetweenPoints(
      layout,
      0,
      centerOf(firstLeft, 'left'),
      centerOf(lastLeft, 'right'),
    );
    if (leftRange === undefined) throw new Error('Falta selección izquierda');
    expect(selectionText(layout, leftRange)).toBe('linea\nlineb');
    const rightRange = selectionBetweenPoints(
      layout,
      0,
      centerOf(firstRight, 'left'),
      centerOf(lastRight, 'right'),
    );
    if (rightRange === undefined) throw new Error('Falta selección derecha');
    expect(selectionText(layout, rightRange)).toBe('derec\nderef');
    const first = layout.glyphs[0];
    const last = layout.glyphs[layout.glyphs.length - 1];
    if (first === undefined || last === undefined) throw new Error('Faltan glifos');
    const allRange = selectionBetweenPoints(
      layout,
      0,
      centerOf(first, 'left'),
      centerOf(last, 'right'),
    );
    if (allRange === undefined) throw new Error('Falta selección completa');
    expect(selectionText(layout, allRange)).toBe('TITULO\nlinea\nlineb\nderec\nderef');
  });

  test('ordena las columnas por su posición horizontal y no por su altura', () => {
    const layout = buildPageLayout([
      ...textRun('aaa', 0, 100),
      ...textRun('aab', 0, 80),
      ...textRun('bbb', 60, 105),
      ...textRun('bbc', 60, 85),
    ]);
    expect(layout.columns).toBe(2);
    const first = layout.glyphs[0];
    const last = layout.glyphs[layout.glyphs.length - 1];
    if (first === undefined || last === undefined) throw new Error('Faltan glifos');
    const range = selectionBetweenPoints(
      layout,
      0,
      centerOf(first, 'left'),
      centerOf(last, 'right'),
    );
    if (range === undefined) throw new Error('Falta selección');
    expect(selectionText(layout, range)).toBe('aaa\naab\nbbb\nbbc');
  });

  test('el doble clic en la última letra selecciona la palabra y lejos no selecciona nada', () => {
    const layout = buildPageLayout(textRun('hola mundo', 20, 100));
    const letterA = layout.glyphs.find((glyph) => glyph.text === 'a');
    if (letterA === undefined) throw new Error('Falta la a');
    const middleY = letterA.box.y + letterA.box.height / 2;
    for (const fraction of [0.2, 0.5, 0.8]) {
      const x = letterA.box.x + letterA.box.width * fraction;
      const range = wordSelectionAt(layout, 0, x, middleY);
      expect(range).toBeDefined();
      if (range === undefined) continue;
      expect(selectionText(layout, range)).toBe('hola');
    }
    expect(wordSelectionAt(layout, 0, 500, 100)).toBeUndefined();
    expect(wordSelectionAt(layout, 0, 20, 300)).toBeUndefined();
  });

  test('selecciona texto girado según su dirección de línea base', () => {
    const layout = buildPageLayout([
      { text: 'A', x: 50, y: 50, width: 5, height: 10, angle: 90 },
      { text: 'B', x: 50, y: 55, width: 5, height: 10, angle: 90 },
    ]);
    const first = layout.glyphs[0];
    const second = layout.glyphs[1];
    if (first === undefined || second === undefined) throw new Error('Faltan glifos');
    expect(pointToSelectionPoint(layout, 0, 46, 52)?.glyphIndex).toBe(first.index);
    expect(pointToSelectionPoint(layout, 0, 46, 57)?.glyphIndex).toBe(second.index);
    const range = wordSelectionAt(layout, 0, 46, 57);
    if (range === undefined) throw new Error('Falta selección girada');
    expect(selectionText(layout, range)).toBe('AB');
    expect(selectionBoxes(layout, range)).toHaveLength(1);
  });

  test('con encabezado que cruza ambas columnas, seleccionar una columna no lo mezcla', () => {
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
    const left = layout.glyphs.filter((glyph) => glyph.columnIndex === 0);
    const right = layout.glyphs.filter((glyph) => glyph.columnIndex === 1);
    const firstLeft = left[0];
    const lastLeft = left[left.length - 1];
    if (firstLeft === undefined || lastLeft === undefined) throw new Error('Falta columna');
    const leftRange = selectionBetweenPoints(
      layout,
      0,
      centerOf(firstLeft, 'left'),
      centerOf(lastLeft, 'right'),
    );
    if (leftRange === undefined) throw new Error('Falta selección izquierda');
    const leftText = selectionText(layout, leftRange);
    expect(leftText).toBe('izquierda uno\nizquierda dos');
    expect(leftText).not.toContain('ENCABEZADO');
    expect(leftText).not.toContain('derecha');
    const first = layout.glyphs[0];
    const last = layout.glyphs[layout.glyphs.length - 1];
    if (first === undefined || last === undefined) throw new Error('Faltan glifos');
    const allRange = selectionBetweenPoints(
      layout,
      0,
      centerOf(first, 'left'),
      centerOf(last, 'right'),
    );
    if (allRange === undefined) throw new Error('Falta selección completa');
    expect(selectionText(layout, allRange)).toBe(
      `${header}\nizquierda uno\nizquierda dos\nderecha uno\nderecha dos`,
    );
    expect(right[0]?.lineIndex).toBeGreaterThan(lastLeft.lineIndex);
  });

  test('coloca las cajas de selección con CropBox, rotación y UserUnit', () => {
    const layout = buildPageLayout(textRun('hola', 30, 40));
    const first = layout.glyphs[0];
    const last = layout.glyphs[layout.glyphs.length - 1];
    if (first === undefined || last === undefined) throw new Error('Faltan glifos');
    const range = selectionBetweenPoints(
      layout,
      0,
      centerOf(first, 'left'),
      centerOf(last, 'right'),
    );
    if (range === undefined) throw new Error('Falta selección');
    const geometry: PageGeometry = {
      cropBox: { left: 20, bottom: 10, right: 120, top: 60 },
      rotation: 90,
      userUnit: 2,
    };
    const rects = selectionDisplayRects(geometry, layout, range);
    expect(rects).toHaveLength(1);
    const rect = rects[0];
    const box = selectionBoxes(layout, range)[0];
    if (rect === undefined || box === undefined) throw new Error('Falta recuadro');
    expect(rect.left).toBeCloseTo((box.y - 10) / 50, 5);
    expect(rect.top).toBeCloseTo((box.x - 20) / 100, 5);
    expect(rect.right).toBeCloseTo((box.y + box.height - 10) / 50, 5);
    expect(rect.bottom).toBeCloseTo((box.x + box.width - 20) / 100, 5);
  });

  test('selecciona hola al final de una página con 50.001 glifos', async () => {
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
      const store = new PageTextStore(async (path, signal) => {
        return fetch(`${server.origin}${path}`, {
          headers: { 'X-Tarteso-Token': server.token },
          ...(signal !== undefined ? { signal } : {}),
        });
      }, id);
      const text = await store.getPage(0);
      expect(text.truncated).toBe(false);
      expect(text.glyphs).toHaveLength(50_001);
      const layout = buildSelectionLayout(text.glyphs);
      const line = layout.lines.find((item) => item.text === 'hola mundo');
      if (line === undefined) throw new Error('Falta la línea final');
      const first = line.glyphs[0];
      const last = line.glyphs[3];
      if (first === undefined || last === undefined) throw new Error('Falta hola');
      const range = selectionBetweenPoints(
        layout,
        0,
        centerOf(first, 'left'),
        centerOf(last, 'right'),
      );
      if (range === undefined) throw new Error('Falta selección');
      expect(selectionText(layout, range)).toBe('hola');
    } finally {
      server.stop();
    }
  }, 30_000);

  test('el servidor sirve el módulo y los estilos de selección', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const html = await (await fetch(`${server.origin}/`)).text();
      expect(html).toContain('/app/selection-feature.ts');
      const css = await fetch(`${server.origin}/styles/selection.css`);
      expect(css.status).toBe(200);
      const script = await fetch(`${server.origin}/app/selection-feature.ts`);
      expect(script.status).toBe(200);
    } finally {
      server.stop();
    }
  });
});
