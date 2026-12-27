import { expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const CONTENT = '0 0 1 rg 0 0 40 40 re f q 40 0 0 40 0 0 cm /Im Do Q';

type MaskFixture = {
  readonly baseDictionary?: string;
  readonly baseData?: Uint8Array;
  readonly extraObjects?: readonly (readonly [number, PdfFixture])[];
  readonly content?: string;
  readonly resourceObjects?: string;
};

function buildMaskPdf(fixture: MaskFixture = {}): Uint8Array {
  const objects = new Map<number, PdfFixture>([
    [1, CATALOG],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      '<< /Type /Page /MediaBox [0 0 40 40] /Resources << /XObject << /Im 4 0 R >> >> /Contents 9 0 R >>',
    ],
    [
      4,
      {
        dictionary:
          fixture.baseDictionary ??
          '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8',
        data: fixture.baseData ?? Uint8Array.of(255, 0, 0, 255, 0, 0),
      },
    ],
    [9, { dictionary: '', data: encoder.encode(fixture.content ?? CONTENT) }],
  ]);
  for (const [number, object] of fixture.extraObjects ?? []) objects.set(number, object);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function imageStream(dictionary: string, data: Uint8Array): PdfFixture {
  return { dictionary, data };
}

function pixel(surface: Surface, x: number, y: number): readonly [number, number, number] {
  const index = (y * surface.width + x) * 4;
  return [
    surface.pixels[index] ?? -1,
    surface.pixels[index + 1] ?? -1,
    surface.pixels[index + 2] ?? -1,
  ];
}

function expectRgb(
  surface: Surface,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  tolerance = 2,
): void {
  const [ar, ag, ab] = pixel(surface, x, y);
  expect(Math.abs(ar - r)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(ag - g)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(ab - b)).toBeLessThanOrEqual(tolerance);
}

function softMaskFixture(
  options: {
    readonly baseData?: Uint8Array;
    readonly matte?: string;
    readonly maskData?: Uint8Array;
  } = {},
): Uint8Array {
  return buildMaskPdf({
    baseDictionary: `/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 5 0 R`,
    baseData: options.baseData ?? Uint8Array.of(255, 0, 0, 255, 0, 0),
    extraObjects: [
      [
        5,
        imageStream(
          `/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8${options.matte ?? ''}`,
          options.maskData ?? Uint8Array.of(0, 128),
        ),
      ],
    ],
  });
}

test('un /SMask DeviceGray compone la imagen sobre el fondo con su alfa', () => {
  const result = openDocument(softMaskFixture()).renderPage(0, 40);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 10, 20, 0, 0, 255);
  expectRgb(result.surface, 30, 20, 128, 0, 127);
});

test('un /SMask con /Matte recupera el color original antes de componer', () => {
  const bytes = softMaskFixture({
    baseData: Uint8Array.of(255, 0, 0, 128, 0, 0),
    matte: ' /Matte [0 0 0]',
  });
  const result = openDocument(bytes).renderPage(0, 40);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 30, 20, 128, 0, 127);
});

test('el promediado de una imagen con /SMask usa alfa premultiplicada', () => {
  const bytes = softMaskFixture({
    baseData: Uint8Array.of(255, 0, 0, 255, 0, 0),
    maskData: Uint8Array.of(0, 255),
  });
  const result = openDocument(bytes).renderPage(0, 1);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 0, 0, 128, 0, 128);
});

test('un /Mask stream ImageMask de 1 bit por defecto pinta la imagen en los ceros', () => {
  const bytes = buildMaskPdf({
    baseDictionary:
      '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask 5 0 R',
    extraObjects: [
      [
        5,
        imageStream(
          '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ImageMask true /BitsPerComponent 1',
          Uint8Array.of(0b01000000),
        ),
      ],
    ],
  });
  const result = openDocument(bytes).renderPage(0, 40);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 10, 20, 255, 0, 0);
  expectRgb(result.surface, 30, 20, 0, 0, 255);
});

test('un /Mask stream ImageMask con /Decode [1 0] invierte la máscara', () => {
  const bytes = buildMaskPdf({
    baseDictionary:
      '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask 5 0 R',
    extraObjects: [
      [
        5,
        imageStream(
          '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ImageMask true /BitsPerComponent 1 /Decode [1 0]',
          Uint8Array.of(0b01000000),
        ),
      ],
    ],
  });
  const result = openDocument(bytes).renderPage(0, 40);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 10, 20, 0, 0, 255);
  expectRgb(result.surface, 30, 20, 255, 0, 0);
});

test('una máscara no admitida anota un problema y no se dibuja como opaca', () => {
  const colorKey = buildMaskPdf({
    baseDictionary:
      '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask [0 0 0 0 0 0]',
  });
  const result = openDocument(colorKey).renderPage(0, 40);
  expect(result.problemCount).toBe(1);
  expectRgb(result.surface, 10, 20, 0, 0, 255);
  expectRgb(result.surface, 30, 20, 0, 0, 255);

  const wrongSpace = buildMaskPdf({
    baseDictionary:
      '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 5 0 R',
    extraObjects: [
      [
        5,
        imageStream(
          '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8',
          Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 255, 255),
        ),
      ],
    ],
  });
  const wrongSpaceResult = openDocument(wrongSpace).renderPage(0, 40);
  expect(wrongSpaceResult.problemCount).toBe(1);
  expectRgb(wrongSpaceResult.surface, 30, 20, 0, 0, 255);
});

test('una máscara con dimensiones distintas o una máscara ImageMask inválida no se pinta', () => {
  const badDimensions = buildMaskPdf({
    baseDictionary:
      '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask 5 0 R',
    extraObjects: [
      [
        5,
        imageStream(
          '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ImageMask true /BitsPerComponent 1',
          Uint8Array.of(0b01000000),
        ),
      ],
    ],
  });
  const result = openDocument(badDimensions).renderPage(0, 40);
  expect(result.problemCount).toBe(1);
  expectRgb(result.surface, 10, 20, 0, 0, 255);

  const notImageMask = buildMaskPdf({
    baseDictionary:
      '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask 5 0 R',
    extraObjects: [
      [
        5,
        imageStream(
          '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
          Uint8Array.of(0, 255),
        ),
      ],
    ],
  });
  const notImageMaskResult = openDocument(notImageMask).renderPage(0, 40);
  expect(notImageMaskResult.problemCount).toBe(1);
  expectRgb(notImageMaskResult.surface, 10, 20, 0, 0, 255);
});

test('un /SMask sigue la orientación de la imagen al girarla', () => {
  const rotated = buildMaskPdf({
    baseDictionary:
      '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 5 0 R',
    baseData: Uint8Array.of(255, 0, 0, 255, 0, 0),
    extraObjects: [
      [
        5,
        imageStream(
          '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
          Uint8Array.of(0, 128),
        ),
      ],
    ],
    content: '0 0 1 rg 0 0 40 40 re f q 0 40 -40 0 40 0 cm /Im Do Q',
  });
  const result = openDocument(rotated).renderPage(0, 40);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 20, 35, 0, 0, 255);
  expectRgb(result.surface, 20, 10, 128, 0, 127);
});

test('una /SMask que se referencia a sí misma se rechaza sin ciclo infinito', () => {
  const bytes = buildMaskPdf({
    baseDictionary:
      '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 4 0 R',
  });
  const result = openDocument(bytes).renderPage(0, 40);
  expect(result.problemCount).toBe(1);
  expectRgb(result.surface, 10, 20, 0, 0, 255);
  expectRgb(result.surface, 30, 20, 0, 0, 255);
});
