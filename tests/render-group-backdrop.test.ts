import { describe, expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

type Rgb = readonly [red: number, green: number, blue: number];

const SIDE = 40;
const TOLERANCE = 2;
const BACKDROP = '0.8 0.6 0.4 rg 0 0 40 40 re f ';
const HALF_RED = 'q /Half gs 1 0 0 rg 0 0 20 20 re f Q ';
const GRAY_SQUARE = '0.5 g 10 0 30 40 re f ';
const RED_ONLY: Rgb = [217, 115, 77];
const encoder = new TextEncoder();

function group(content: string, entries = ''): PdfFixture {
  return {
    dictionary:
      '/Type /XObject /Subtype /Form /BBox [0 0 40 40] ' +
      `/Group << /S /Transparency${entries} >> /Resources 5 0 R`,
    data: encoder.encode(content),
  };
}

function draw(outer: PdfFixture, inner: PdfFixture): Surface {
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 ${SIDE} ${SIDE}] /Resources 5 0 R /Contents 4 0 R ` +
        '/Group << /S /Transparency /CS /DeviceRGB >> >>',
    ],
    [4, { dictionary: '', data: encoder.encode(`${BACKDROP}/Half gs /Outer Do`) }],
    [
      5,
      '<< /ExtGState << /Half << /ca 0.5 >> /Multiply << /BM /Multiply >> >> ' +
        '/XObject << /Outer 6 0 R /Inner 7 0 R >> >>',
    ],
    [6, outer],
    [7, inner],
  ]);
  const result = openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, SIDE);
  expect(result.problemCount).toBe(0);
  return result.surface;
}

function expectPixel(surface: Surface, x: number, y: number, expected: Rgb): void {
  const start = ((SIDE - 1 - y) * SIDE + x) * 4;
  for (const [channel, value] of expected.entries()) {
    const actual = surface.pixels[start + channel] ?? Number.NaN;
    expect(Math.abs(actual - value)).toBeLessThanOrEqual(TOLERANCE);
  }
}

describe('un grupo no aislado que empieza con pintura Normal', () => {
  test('mezcla después con el fondo y con lo que ya había pintado', () => {
    const surface = draw(group(`${HALF_RED}/Multiply gs ${GRAY_SQUARE}`), group(''));
    expectPixel(surface, 5, 5, RED_ONLY);
    expectPixel(surface, 15, 5, [159, 96, 64]);
    expectPixel(surface, 30, 30, [153, 115, 77]);
    expectPixel(surface, 5, 30, [204, 153, 102]);
  });

  test('presta su fondo al grupo interior que lo necesita', () => {
    const inner = group(`/Multiply gs ${GRAY_SQUARE}`);
    const surface = draw(group(`${HALF_RED}/Half gs /Inner Do`), inner);
    expectPixel(surface, 5, 5, RED_ONLY);
    expectPixel(surface, 15, 5, [188, 105, 70]);
    expectPixel(surface, 30, 30, [179, 134, 89]);
    expectPixel(surface, 5, 30, [204, 153, 102]);
  });

  test('recupera el fondo para un grupo interior que se fusiona entero', () => {
    const surface = draw(group(`${HALF_RED}/Multiply gs /Inner Do`), group(GRAY_SQUARE));
    expectPixel(surface, 5, 5, RED_ONLY);
    expectPixel(surface, 15, 5, [159, 96, 64]);
    expectPixel(surface, 30, 30, [153, 115, 77]);
  });

  test('presta su fondo a un grupo interior knockout', () => {
    const inner = group(`0 0 1 rg 10 0 30 40 re f /Half gs 1 g 10 0 30 40 re f`, ' /K true');
    const surface = draw(group(`${HALF_RED}/Half gs /Inner Do`), inner);
    expectPixel(surface, 5, 5, RED_ONLY);
    expectPixel(surface, 15, 5, [220, 137, 102]);
    expectPixel(surface, 30, 30, [210, 166, 121]);
  });

  test('pinta el relleno y el trazo de un mismo objeto como uno solo', () => {
    const object = 'q /Half gs /Multiply gs 0.5 g 0.5 G 4 w 10 10 20 20 re B Q';
    const surface = draw(group(`${HALF_RED}${object}`), group(''));
    expectPixel(surface, 5, 5, RED_ONLY);
    expectPixel(surface, 25, 25, [179, 134, 89]);
    expectPixel(surface, 5, 30, [204, 153, 102]);
  });
});
