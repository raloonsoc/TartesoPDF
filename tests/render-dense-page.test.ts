import { expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const DENSE = 100_000;
const SIDE = 100;
const encoder = new TextEncoder();
const ROUNDED_DOT =
  '50.2 50.5 m 50.2 50.9 50.8 50.9 50.8 50.5 c 50.8 50.1 50.2 50.1 50.2 50.5 c f\n';

function pixelsOf(content: string): Uint8ClampedArray {
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${SIDE} ${SIDE}] /Contents 4 0 R >>`],
      [4, { dictionary: '', data: encoder.encode(content) }],
    ]),
    '/Root 1 0 R',
  );
  return openDocument(bytes).renderPage(0, SIDE).surface.pixels;
}

function darkness(pixels: Uint8ClampedArray, x: number, y: number): number {
  return 255 - (pixels[(y * SIDE + x) * 4] ?? 0);
}

test('una mancha curva se pinta igual antes y después de que la página sea densa', () => {
  const hidden = '-5 -5 m -4 -5 l -4 -4 l f\n'.repeat(DENSE);

  const sparse = pixelsOf(ROUNDED_DOT);
  const dense = pixelsOf(hidden + ROUNDED_DOT);

  expect(darkness(sparse, 50, 49)).toBeGreaterThan(0);
  expect(Math.abs(darkness(dense, 50, 49) - darkness(sparse, 50, 49))).toBeLessThanOrEqual(24);
}, 30_000);
