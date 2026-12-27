import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import type { PageLimits } from '../src/cos/budget.ts';
import { openDocument, PageError } from '../src/render/open-document.ts';
import { buildCompressedPdf } from './pdf-builder.ts';

const LONG_SIDE = 100;
const TREE_OBJECTS = [1, 2, 3];

function lazyMediaBoxPdf(): Uint8Array {
  return buildCompressedPdf(
    new Map([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] >>'],
      [3, '<< /Type /Page /MediaBox 4 0 R >>'],
      [4, '[0 0 30 20]'],
    ]),
    '/Root 1 0 R',
    '',
    deflateSync,
    new Set(TREE_OBJECTS),
  );
}

function lateClock(punctualReadings = 1): PageLimits {
  let readings = 0;
  return {
    maxMilliseconds: 1,
    now: () => {
      readings += 1;
      return readings <= punctualReadings ? 0 : 100;
    },
  };
}

const uses = [
  {
    name: 'dibujar',
    use: (limits: PageLimits) =>
      openDocument(lazyMediaBoxPdf(), { page: limits }).renderPage(0, LONG_SIDE),
  },
  {
    name: 'extraer el texto',
    use: (limits: PageLimits) => openDocument(lazyMediaBoxPdf(), { page: limits }).pageText(0),
  },
];

test.each(uses)('al $name, leer los atributos de la página gasta su plazo', ({ use }) => {
  expect(() => use(lateClock())).toThrow(PageError);
  expect(() => use(lateClock())).toThrow(/presupuesto de tiempo/);
});

test.each(uses)(
  'al $name, no da por completa una página cuyos atributos llegan tarde',
  ({ use }) => {
    expect(() => use(lateClock(3))).toThrow(/presupuesto de tiempo/);
  },
);

test('un plazo agotado al leer los atributos no se recuerda como página rota', () => {
  let now = () => 0;
  let readings = 0;
  const document = openDocument(lazyMediaBoxPdf(), {
    page: { maxMilliseconds: 1, now: () => now() },
  });
  now = () => {
    readings += 1;
    return readings === 1 ? 0 : 100;
  };
  expect(() => document.renderPage(0, LONG_SIDE)).toThrow(PageError);

  now = () => 0;
  const result = document.renderPage(0, LONG_SIDE);

  expect(result.completion).toEqual({ kind: 'complete' });
  expect(result.widthPoints).toBe(30);
});
