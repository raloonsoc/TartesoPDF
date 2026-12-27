import { expect, spyOn, test } from 'bun:test';
import * as assets from '../src/fonts/fallback-assets.ts';
import { openDocument } from '../src/render/open-document.ts';
import { buildTextPdf } from './text-fixtures.ts';

function assetsReadDrawing(widths: Readonly<Record<number, number>> | undefined): string[] {
  const reads = spyOn(assets, 'readFallbackAsset');
  const font = {
    name: 'Times-Roman',
    programEntry: 'none' as const,
    encoding: '/WinAnsiEncoding',
    ...(widths === undefined ? { omitWidths: true } : { firstChar: 65, lastChar: 65, widths }),
  };
  const content = 'BT /F1 20 Tf 10 20 Td (A) Tj ET';
  openDocument(buildTextPdf({ fonts: [font], content })).renderPage(0, 100);
  const assetsRead = reads.mock.calls.map(([asset]) => asset);
  reads.mockRestore();
  return assetsRead;
}

test('Times con /Widths solo lee XITS', () => {
  expect(assetsReadDrawing({ 65: 722 })).toEqual(['XITS-Regular']);
});

test('Times sin /Widths lee además las medidas estándar', () => {
  expect(assetsReadDrawing(undefined)).toEqual(['LiberationSerif-Regular']);
});
