import { expect, test } from 'bun:test';
import { PdfError } from '../src/cos/pdf-error.ts';
import { DocumentError, openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, buildCompressedPdf } from './pdf-builder.ts';

const encoder = new TextEncoder();
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';

function threePages(): Map<number, string> {
  return new Map([
    [1, CATALOG],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] >>'],
    [3, '<< /Type /Page >>'],
    [4, '<< /Type /Page >>'],
    [5, '<< /Type /Page /MediaBox [0 0 300 400] >>'],
  ]);
}

test('abre un PDF clásico de tres páginas', () => {
  expect(openDocument(buildClassicPdf(threePages(), '/Root 1 0 R'))).toEqual({ pageCount: 3 });
});

test('abre un PDF comprimido de tres páginas', () => {
  expect(openDocument(buildCompressedPdf(threePages(), '/Root 1 0 R'))).toEqual({ pageCount: 3 });
});

test('cuenta las páginas rotas', () => {
  const bytes = buildClassicPdf(
    new Map([
      [1, CATALOG],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] >>'],
      [3, '42'],
      [4, '<< /Type /Page >>'],
    ]),
    '/Root 1 0 R',
  );
  expect(openDocument(bytes)).toEqual({ pageCount: 2 });
});

test('rechaza bytes que no son un PDF con la causa original', () => {
  let caught: unknown;
  try {
    openDocument(encoder.encode('esto no es un pdf'));
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DocumentError);
  if (caught instanceof DocumentError) expect(caught.cause).toBeInstanceOf(PdfError);
});
