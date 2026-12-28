import { expect, test } from 'bun:test';

import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const CURVES = 20_000;

test('avisa una sola vez por página de que las curvas pasan a ser cuerdas', () => {
  const huge = `0 0 m ${'1000000 0 0 1000000 0 0 c '.repeat(CURVES)}f `;
  const content = new TextEncoder().encode(huge.repeat(2));
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>'],
      [4, { dictionary: '', data: content }],
    ]),
    '/Root 1 0 R',
  );
  const document = openDocument(bytes, { parallel: false });

  const first = document.renderPage(0, 100);
  const second = document.renderPage(0, 100);

  for (const result of [first, second]) {
    expect(result.problems.filter((problem) => problem.includes('cuerdas'))).toHaveLength(1);
    expect(result.problemCount).toBe(1);
  }
}, 60_000);
