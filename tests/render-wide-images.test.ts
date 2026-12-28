import { describe, expect, test } from 'bun:test';
import { unpackSamples } from '../src/images/samples.ts';
import { unpackStencil } from '../src/images/stencil.ts';
import { openDocument } from '../src/render/open-document.ts';
import type { RenderPageResult } from '../src/render/render-page.ts';
import { compressed, imagePdf } from './huge-image-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const GRAY = '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode';
const STENCIL = '/ImageMask true /BitsPerComponent 1 /Filter /FlateDecode';
const SLOW_TEST_MILLISECONDS = 30_000;
const LONG = 120_000;
const SHORT = 16;
const LIMIT = 1 << 24;

function render(bytes: Uint8Array): RenderPageResult {
  return openDocument(bytes).renderPage(0, 100);
}

function redAt({ surface }: RenderPageResult, x: number, y: number): number {
  return surface.pixels[(y * surface.width + x) * 4] ?? -1;
}

function halves(width: number, height: number, first: number, second: number): Uint8Array {
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const near = width > height ? x < width / 2 : y < height / 2;
      data[y * width + x] = near ? first : second;
    }
  }
  return data;
}

function halfStencil(width: number, height: number): Uint8Array {
  const rowBytes = Math.ceil(width / 8);
  const data = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) data.fill(0xff, y * rowBytes + rowBytes / 2, (y + 1) * rowBytes);
  return data;
}

function gray(width: number, height: number, data: Uint8Array): RenderPageResult {
  return render(
    imagePdf({ dictionary: `/Width ${width} /Height ${height} ${GRAY}`, data: compressed(data) }),
  );
}

function softMasked(width: number, height: number): RenderPageResult {
  const mask: PdfFixture = {
    dictionary: `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} ${GRAY}`,
    data: compressed(halves(width, height, 255, 0)),
  };
  return render(
    imagePdf({
      dictionary: `/Width 2 /Height 2 ${GRAY} /SMask 6 0 R`,
      data: compressed(new Uint8Array(4)),
      extra: [[6, mask]],
    }),
  );
}

describe('imagen con un lado mayor que 65535', () => {
  test('de 120000 × 16 se dibuja entera', () => {
    const result = gray(LONG, SHORT, halves(LONG, SHORT, 40, 200));

    expect(result.problems).toEqual([]);
    expect(redAt(result, 25, 50)).toBe(40);
    expect(redAt(result, 75, 50)).toBe(200);
  });

  test('de 16 × 120000 se dibuja entera', () => {
    const result = gray(SHORT, LONG, halves(SHORT, LONG, 40, 200));

    expect(result.problems).toEqual([]);
    expect(redAt(result, 50, 25)).toBe(40);
    expect(redAt(result, 50, 75)).toBe(200);
  });

  test('como máscara de imagen de 1 bit se pinta donde marca', () => {
    const result = render(
      imagePdf({
        dictionary: `/Width ${LONG} /Height ${SHORT} ${STENCIL}`,
        data: compressed(halfStencil(LONG, SHORT)),
      }),
    );

    expect(result.problems).toEqual([]);
    expect(redAt(result, 25, 50)).toBe(0);
    expect(redAt(result, 75, 50)).toBe(255);
  });

  test('como /SMask recorta la imagen', () => {
    const result = softMasked(LONG, SHORT);

    expect(result.problems).toEqual([]);
    expect(redAt(result, 25, 50)).toBe(0);
    expect(redAt(result, 75, 50)).toBe(255);
  });

  test('en línea se dibuja entera', () => {
    const samples = `${'('.repeat(35_000)}${'x'.repeat(35_000)}`;
    const result = render(
      imagePdf({
        dictionary: `/Width 1 /Height 1 ${GRAY}`,
        data: compressed(Uint8Array.of(0)),
        content: `100 0 0 100 0 0 cm BI /W 70000 /H 1 /CS /G /BPC 8 ID ${samples} EI`,
      }),
    );

    expect(result.problems).toEqual([]);
    expect(redAt(result, 25, 50)).toBe(40);
    expect(redAt(result, 75, 50)).toBe(120);
  });

  test.each([
    [1, LIMIT],
    [LIMIT, 1],
  ])(
    'de %i × %i se dibuja',
    (width, height) => {
      const result = gray(width, height, halves(width, height, 40, 200));

      expect(result.problems).toEqual([]);
      expect(redAt(result, width > height ? 25 : 50, width > height ? 50 : 25)).toBe(40);
      expect(redAt(result, width > height ? 75 : 50, width > height ? 50 : 75)).toBe(200);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test.each([
    ['recta', '100 0 0 100 0 0 cm /Im Do'],
    ['inclinada', '100 1 -1 100 0 0 cm /Im Do'],
  ])(
    'de 16777216 × 1 con un /SMask de otra rejilla se dibuja %s',
    (_, content) => {
      const mask: PdfFixture = {
        dictionary: `/Type /XObject /Subtype /Image /Width ${LIMIT - 1} /Height 1 ${GRAY}`,
        data: compressed(halves(LIMIT - 1, 1, 255, 0)),
      };
      const result = render(
        imagePdf({
          dictionary: `/Width ${LIMIT} /Height 1 ${GRAY} /SMask 6 0 R`,
          data: compressed(new Uint8Array(LIMIT)),
          content,
          extra: [[6, mask]],
        }),
      );

      expect(result.problems).toEqual([]);
      expect(redAt(result, 25, 50)).toBe(0);
      expect(redAt(result, 75, 50)).toBe(255);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test.each([
    [LIMIT + 1, 1],
    [1, LIMIT + 1],
    [131_072, 65_536],
  ])('de %i × %i no sale y se avisa', (width, height) => {
    const result = gray(width, height, Uint8Array.of(0));

    expect(result.problems.join(' ')).toContain('dimensiones fuera de los límites');
  });

  test('con filas de más muestras que el tope no sale y se avisa', () => {
    const colorants = Array.from({ length: 8 }, (_, index) => `/C${index}`).join(' ');
    const result = render(
      imagePdf({
        dictionary: `/Width ${LIMIT} /Height 1 /BitsPerComponent 1 /ColorSpace [/DeviceN [${colorants}] /DeviceGray 6 0 R] /Filter /FlateDecode`,
        data: compressed(new Uint8Array(LIMIT)),
        extra: [
          [
            6,
            {
              dictionary: `/FunctionType 4 /Domain [${'0 1 '.repeat(8)}] /Range [0 1]`,
              data: encoder.encode('{ pop pop pop pop pop pop pop }'),
            },
          ],
        ],
      }),
    );

    expect(result.problems.join(' ')).toContain('muestras por fila');
  });

  test.each([
    ['CCITTFaxDecode', '/DecodeParms << /Columns 70000 >>'],
    ['JBIG2Decode', ''],
  ])('con %s conserva el tope de 65535', (filter, parameters) => {
    const result = render(
      imagePdf({
        dictionary: `/Width 70000 /Height 1 /ImageMask true /Filter /${filter} ${parameters}`,
        data: Uint8Array.of(0),
      }),
    );

    expect(result.problems.join(' ')).toContain('65535');
  });
});

describe('desempaquetado de muestras', () => {
  test('rechaza un lado mayor que 16777216', () => {
    const options = { height: 1, bitsPerComponent: 8, components: 1, decode: [0, 1] };

    expect(() => unpackSamples(new Uint8Array(1), { ...options, width: LIMIT + 1 })).toThrow(
      'límites',
    );
    expect(() => unpackStencil(new Uint8Array(1), 1, LIMIT + 1, 0)).toThrow('no válidas');
  });
});
