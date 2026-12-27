import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import {
  bytesFromBase64,
  CMYK_BASELINE,
  GRAY_BASELINE,
  PROGRESSIVE_RGB_420,
  threeChannelBaseline,
  ycckWhiteBaseline,
} from './jpeg-fixtures.ts';

const encoder = new TextEncoder();
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';

type ImageFixture = {
  readonly dictionary: string;
  readonly data: Uint8Array;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly content: string;
  readonly rotation?: number;
};

function buildImagePdf(fixture: ImageFixture): Uint8Array {
  const rotation = fixture.rotation === undefined ? '' : ` /Rotate ${fixture.rotation}`;
  const objects = new Map<number, PdfFixture>([
    [1, CATALOG],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 ${fixture.pageWidth} ${fixture.pageHeight}]${rotation} /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>`,
    ],
    [
      4,
      {
        dictionary: `/Type /XObject /Subtype /Image ${fixture.dictionary}`,
        data: fixture.data,
      },
    ],
    [5, { dictionary: '', data: encoder.encode(fixture.content) }],
  ]);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function pixel(surface: Surface, x: number, y: number): readonly [number, number, number, number] {
  const index = (y * surface.width + x) * 4;
  return [
    surface.pixels[index] ?? -1,
    surface.pixels[index + 1] ?? -1,
    surface.pixels[index + 2] ?? -1,
    surface.pixels[index + 3] ?? -1,
  ];
}

function expectRgb(
  surface: Surface,
  x: number,
  y: number,
  red: number,
  green: number,
  blue: number,
  tolerance: number,
): void {
  const [actualRed, actualGreen, actualBlue] = pixel(surface, x, y);
  expect(Math.abs(actualRed - red)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actualGreen - green)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actualBlue - blue)).toBeLessThanOrEqual(tolerance);
}

function renderTransform(adobe: boolean, transform: number) {
  const bytes = buildImagePdf({
    dictionary: `/Width 8 /Height 8 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /DecodeParms << /ColorTransform ${transform} >>`,
    data: threeChannelBaseline(adobe),
    pageWidth: 8,
    pageHeight: 8,
    content: '8 0 0 8 0 0 cm /Im Do',
  });
  return openDocument(bytes).renderPage(0, 8);
}

test('ColorTransform cero preserva las tres muestras JPEG sin marcador Adobe', () => {
  const result = renderTransform(false, 0);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 2, 2, 255, 128, 128, 1);
});

test('el marcador Adobe YCbCr prevalece sobre los identificadores RGB y ColorTransform', () => {
  const result = renderTransform(true, 0);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 2, 2, 255, 255, 255, 1);
});

test('un ColorTransform fuera de rango se diagnostica en la imagen', () => {
  expect(renderTransform(false, 2).problems[0]).toContain('ColorTransform');
});

test('dibuja un JPEG progresivo en color con submuestreo en sus colores conocidos', () => {
  const bytes = buildImagePdf({
    dictionary:
      '/Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
    data: bytesFromBase64(PROGRESSIVE_RGB_420),
    pageWidth: 32,
    pageHeight: 32,
    content: 'q 32 0 0 32 0 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 32);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 6, 6, 255, 0, 0, 12);
  expectRgb(result.surface, 26, 6, 0, 255, 0, 12);
  expectRgb(result.surface, 6, 26, 0, 0, 255, 12);
  expectRgb(result.surface, 26, 26, 255, 255, 0, 12);
});

test('respeta la orientación al colocar la imagen con una CTM reflejada', () => {
  const bytes = buildImagePdf({
    dictionary:
      '/Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
    data: bytesFromBase64(PROGRESSIVE_RGB_420),
    pageWidth: 32,
    pageHeight: 32,
    content: 'q -32 0 0 32 32 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 32);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 26, 6, 255, 0, 0, 12);
  expectRgb(result.surface, 6, 6, 0, 255, 0, 12);
  expectRgb(result.surface, 26, 26, 0, 0, 255, 12);
  expectRgb(result.surface, 6, 26, 255, 255, 0, 12);
});

test('dibuja un JPEG CMYK/YCCK con /Decode invertido y APP14 Adobe', () => {
  const bytes = buildImagePdf({
    dictionary:
      '/Width 16 /Height 16 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0]',
    data: bytesFromBase64(CMYK_BASELINE),
    pageWidth: 16,
    pageHeight: 16,
    content: 'q 16 0 0 16 0 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 16);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 3, 3, 0, 173, 239, 18);
  expectRgb(result.surface, 12, 3, 236, 1, 139, 18);
  expectRgb(result.surface, 3, 12, 255, 241, 1, 18);
  expectRgb(result.surface, 12, 12, 34, 31, 32, 18);
});

test('dibuja un JPEG YCCK con APP14 transform 2 y /Decode invertido', () => {
  const bytes = buildImagePdf({
    dictionary:
      '/Width 8 /Height 8 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0]',
    data: ycckWhiteBaseline(),
    pageWidth: 8,
    pageHeight: 8,
    content: 'q 8 0 0 8 0 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 8);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 4, 4, 54, 54, 57, 18);
});

test('dibuja un JPEG gris baseline', () => {
  const bytes = buildImagePdf({
    dictionary:
      '/Width 16 /Height 16 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
    data: bytesFromBase64(GRAY_BASELINE),
    pageWidth: 16,
    pageHeight: 16,
    content: 'q 16 0 0 16 0 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 16);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 2, 8, 32, 32, 32, 4);
  expectRgb(result.surface, 12, 8, 224, 224, 224, 4);
});

test('reduce una trama fina promediando hasta conservar el gris medio', () => {
  const width = 32;
  const height = 32;
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = (x + y) % 2 === 0 ? 0 : 255;
      const offset = (y * width + x) * 3;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
    }
  }
  const bytes = buildImagePdf({
    dictionary:
      '/Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode',
    data: deflateSync(data),
    pageWidth: 8,
    pageHeight: 8,
    content: 'q 8 0 0 8 0 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 8);
  expect(result.problemCount).toBe(0);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const [red, green, blue] = pixel(result.surface, x, y);
      expect(Math.abs(red - 128)).toBeLessThanOrEqual(2);
      expect(Math.abs(green - 128)).toBeLessThanOrEqual(2);
      expect(Math.abs(blue - 128)).toBeLessThanOrEqual(2);
    }
  }
});

test('desempaqueta muestras PDF de 1 bit con relleno de fila y Decode', () => {
  const bytes = buildImagePdf({
    dictionary: '/Width 3 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 1 /Decode [1 0]',
    data: Uint8Array.of(0b10100000, 0b01000000),
    pageWidth: 3,
    pageHeight: 2,
    content: 'q 3 0 0 2 0 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 3);
  expect(result.problemCount).toBe(0);
  expect(pixel(result.surface, 0, 0)).toEqual([0, 0, 0, 255]);
  expect(pixel(result.surface, 1, 0)).toEqual([255, 255, 255, 255]);
  expect(pixel(result.surface, 2, 0)).toEqual([0, 0, 0, 255]);
  expect(pixel(result.surface, 0, 1)).toEqual([255, 255, 255, 255]);
  expect(pixel(result.surface, 1, 1)).toEqual([0, 0, 0, 255]);
});

test('desempaqueta muestras PDF de 16 bits y respeta el Decode', () => {
  const data = Uint8Array.of(0x11, 0x11, 0xee, 0xee);
  const bytes = buildImagePdf({
    dictionary: '/Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 16',
    data,
    pageWidth: 2,
    pageHeight: 1,
    content: 'q 2 0 0 1 0 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 2);
  expect(result.problemCount).toBe(0);
  expect(pixel(result.surface, 0, 0)[0]).toBe(0x11);
  expect(pixel(result.surface, 1, 0)[0]).toBe(0xee);
});

test('respeta los límites del lienzo al colocar una imagen parcialmente fuera', () => {
  const bytes = buildImagePdf({
    dictionary: '/Width 16 /Height 16 /ColorSpace /DeviceGray /BitsPerComponent 8',
    data: new Uint8Array(16 * 16).fill(64),
    pageWidth: 20,
    pageHeight: 20,
    content: 'q 16 0 0 16 10 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 20);
  expect(result.problemCount).toBe(0);
  expect(pixel(result.surface, 5, 5)).toEqual([255, 255, 255, 255]);
  expect(pixel(result.surface, 15, 5)).toEqual([64, 64, 64, 255]);
  expect(pixel(result.surface, 15, 15)).toEqual([64, 64, 64, 255]);
  expect(pixel(result.surface, 19, 15)).toEqual([64, 64, 64, 255]);
});

test('puede dibujar dos veces el mismo XObject de imagen', () => {
  const bytes = buildImagePdf({
    dictionary: '/Width 4 /Height 4 /ColorSpace /DeviceGray /BitsPerComponent 8',
    data: new Uint8Array(16).fill(90),
    pageWidth: 4,
    pageHeight: 4,
    content: 'q 4 0 0 4 0 0 cm /Im Do /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 4);
  expect(result.problemCount).toBe(0);
  expect(pixel(result.surface, 2, 2)).toEqual([90, 90, 90, 255]);
});

test('gira una imagen con la página /Rotate 90', () => {
  const bytes = buildImagePdf({
    dictionary:
      '/Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
    data: bytesFromBase64(PROGRESSIVE_RGB_420),
    pageWidth: 32,
    pageHeight: 32,
    rotation: 90,
    content: 'q 32 0 0 32 0 0 cm /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 32);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 26, 6, 255, 0, 0, 12);
  expectRgb(result.surface, 26, 26, 0, 255, 0, 12);
  expectRgb(result.surface, 6, 6, 0, 0, 255, 12);
  expectRgb(result.surface, 6, 26, 255, 255, 0, 12);
});

test('un JPEG truncado anota un problema y conserva el resto de la página', () => {
  const truncated = bytesFromBase64(PROGRESSIVE_RGB_420).subarray(0, 180);
  const bytes = buildImagePdf({
    dictionary:
      '/Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
    data: truncated,
    pageWidth: 32,
    pageHeight: 32,
    content: '1 0 0 rg 0 0 10 10 re f q 32 0 0 32 0 0 cm /Im Do Q 0 0 1 rg 22 0 10 10 re f',
  });
  const result = openDocument(bytes).renderPage(0, 32);
  expect(result.problemCount).toBeGreaterThanOrEqual(1);
  expectRgb(result.surface, 4, 28, 255, 0, 0, 0);
  expectRgb(result.surface, 26, 28, 0, 0, 255, 0);
});

test('unas muestras truncadas no pierden la página', () => {
  const bytes = buildImagePdf({
    dictionary: '/Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8',
    data: Uint8Array.of(128),
    pageWidth: 8,
    pageHeight: 8,
    content: '1 0 0 rg 0 0 8 8 re f q /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 8);
  expect(result.problemCount).toBe(1);
  expectRgb(result.surface, 4, 4, 255, 0, 0, 0);
});

test('una imagen con dimensiones desmesuradas se rechaza sin reservar memoria', () => {
  const bytes = buildImagePdf({
    dictionary: '/Width 100000 /Height 100000 /ColorSpace /DeviceGray /BitsPerComponent 8',
    data: new Uint8Array(4),
    pageWidth: 10,
    pageHeight: 10,
    content: '0 1 0 rg 0 0 10 10 re f q /Im Do Q',
  });
  const result = openDocument(bytes).renderPage(0, 10);
  expect(result.problemCount).toBe(1);
  expectRgb(result.surface, 5, 5, 0, 255, 0, 0);
});

test('dibuja una imagen en línea en la página', () => {
  const surface = openDocument(
    buildImagePdf({
      dictionary: '/Width 1 /Height 1 /ColorSpace /DeviceGray',
      data: Uint8Array.of(0),
      pageWidth: 2,
      pageHeight: 1,
      content: '2 0 0 1 0 0 cm BI /W 2 /H 1 /CS /RGB /BPC 8 /F /AHx ID ff00000000ff> EI',
    }),
  ).renderPage(0, 2).surface;

  expectRgb(surface, 0, 0, 255, 0, 0, 0);
  expectRgb(surface, 1, 0, 0, 0, 255, 0);
});
