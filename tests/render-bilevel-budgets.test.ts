import { describe, expect, test } from 'bun:test';
import { PageBudget } from '../src/cos/budget.ts';
import { CosDocument } from '../src/cos/document.ts';
import { readPages } from '../src/cos/page-tree.ts';
import { interpretPage } from '../src/content/interpreter.ts';
import { IDENTITY } from '../src/content/matrix.ts';
import { openDocument } from '../src/render/open-document.ts';
import type { RenderPageResult } from '../src/render/render-page.ts';
import { interpretContent } from './content-fixtures.ts';
import { pageSegment, segments } from './jbig2-segments.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const SIDE = 512;
const WHITE_G4 = new Uint8Array(SIDE / 8).fill(0xff);
const FIRST_SQUARE = '1 0 0 rg 0 90 10 10 re f ';
const IMAGE = `/Type /XObject /Subtype /Image /Width ${SIDE} /Height ${SIDE} /ColorSpace /DeviceGray /BitsPerComponent 1`;
const FAX = `/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns ${SIDE} >>`;
const BLACK_PAGE = pageSegment(SIDE, SIDE, 4);

const encoder = new TextEncoder();

function buildPage(
  content: Uint8Array,
  extra: readonly (readonly [number, PdfFixture])[] = [],
): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [
        3,
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /A 5 0 R /B 6 0 R >> >> /Contents 4 0 R >>',
      ],
      [4, { dictionary: '', data: content }],
      ...extra,
    ]),
    '/Root 1 0 R',
  );
}

function redAt(result: RenderPageResult, x: number, y: number): number[] {
  const offset = (y * result.surface.width + x) * 4;
  return [...result.surface.pixels.subarray(offset, offset + 3)];
}

describe('presupuesto de página con imágenes de dos niveles', () => {
  test.each([
    [
      'JBIG2',
      {
        dictionary: `${IMAGE} /Filter /JBIG2Decode`,
        data: segments(...Array.from({ length: 8 }, () => BLACK_PAGE)),
      },
      2_000_000,
    ],
    ['CCITT', { dictionary: `${IMAGE} ${FAX}`, data: WHITE_G4 }, 1_450_000],
  ])('una imagen %s que lo agota deja la página parcial', (_name, image, maxWork) => {
    const bytes = buildPage(encoder.encode(`${FIRST_SQUARE}/A Do`), [[5, image]]);

    const result = openDocument(bytes, { page: { maxWork } }).renderPage(0, 100);

    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
    expect(redAt(result, 5, 5)).toEqual([255, 0, 0]);
  });

  test('la medición de una imagen CCITT en línea carga sus filas', () => {
    const content = Buffer.concat([
      Buffer.from(`BI /W ${SIDE} /H ${SIDE} /IM true /F /CCF /DP << /K -1 /Columns ${SIDE} >> ID `),
      WHITE_G4,
      Buffer.from('\nEI'),
    ]);
    const document = CosDocument.open(buildPage(content));
    const [page] = readPages(document);
    if (page === undefined || page.kind !== 'page') throw new Error('Falta la página');
    const budget = new PageBudget({ maxWork: 100_000 });
    const target = interpretContent({}).recording.target;

    const report = interpretPage(document, page, IDENTITY, target, undefined, {
      budget,
      drawImages: false,
    });

    expect(report.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  });

  test('/JBIG2Globals carga sus bytes en cada imagen que lo usa', () => {
    const globals = segments({ number: 0, type: 62, data: new Array(100_000).fill(0) });
    const image: PdfFixture = {
      dictionary: `${IMAGE} /Filter /JBIG2Decode /DecodeParms << /JBIG2Globals 7 0 R >>`,
      data: segments(pageSegment(SIDE, SIDE)),
    };
    const bytes = buildPage(encoder.encode(`${FIRST_SQUARE}/A Do /B Do`), [
      [5, image],
      [6, image],
      [7, { dictionary: '', data: globals }],
    ]);

    const result = openDocument(bytes, { page: { maxDecodedBytes: 150_000 } }).renderPage(0, 100);

    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'decoded-bytes' });
    expect(redAt(result, 5, 5)).toEqual([255, 0, 0]);
  });
});
