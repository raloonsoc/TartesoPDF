import { expect, spyOn, test } from 'bun:test';
import type { DrawTarget, PaintSource } from '../src/content/draw-target.ts';
import { interpretPage, interpretTilingPattern } from '../src/content/interpreter.ts';
import { IDENTITY } from '../src/content/matrix.ts';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { buildContentPage } from './content-fixtures.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import {
  BAR_GLYPH,
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  SQUARE_GLYPH,
  TRIANGLE_GLYPH,
} from './text-fixtures.ts';

const encoder = new TextEncoder();
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const WHITE = [255, 255, 255] as const;
const RED = [255, 0, 0] as const;
const GREEN = [0, 255, 0] as const;
const BLUE = [0, 0, 255] as const;

type PageFixture = {
  readonly content: string;
  readonly resources?: string;
  readonly extraObjects?: readonly (readonly [number, PdfFixture])[];
  readonly width?: number;
  readonly height?: number;
};

function buildPagePdf(options: PageFixture): Uint8Array {
  const width = options.width ?? 100;
  const height = options.height ?? 100;
  const resources = options.resources === undefined ? '' : ` /Resources ${options.resources}`;
  const objects = new Map<number, PdfFixture>([
    [1, CATALOG],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /MediaBox [0 0 ${width} ${height}]${resources} /Contents 4 0 R >>`],
    [4, { dictionary: '', data: encoder.encode(options.content) }],
  ]);
  for (const [number, object] of options.extraObjects ?? []) objects.set(number, object);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function render(options: PageFixture): {
  readonly surface: Surface;
  readonly problemCount: number;
  readonly problems: readonly string[];
} {
  const width = options.width ?? 100;
  return openDocument(buildPagePdf(options)).renderPage(0, width);
}

function pixelAt(surface: Surface, x: number, y: number): readonly [number, number, number] {
  const index = ((surface.height - 1 - Math.floor(y)) * surface.width + Math.floor(x)) * 4;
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
  expected: readonly [number, number, number],
  tolerance = 2,
): void {
  const actual = pixelAt(surface, x, y);
  expect(Math.abs(actual[0] - expected[0])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actual[1] - expected[1])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actual[2] - expected[2])).toBeLessThanOrEqual(tolerance);
}

function stream(dictionary: string, content: string | Uint8Array): PdfFixture {
  return { dictionary, data: typeof content === 'string' ? encoder.encode(content) : content };
}

function tilingPattern(content: string, extra = '', resources = ''): PdfFixture {
  return stream(
    `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10${extra}${resources}`,
    content,
  );
}

function axialFunction(c0: readonly number[], c1: readonly number[], exponent = 1): string {
  return `<< /FunctionType 2 /Domain [0 1] /C0 [${c0.join(' ')}] /C1 [${c1.join(' ')}] /N ${exponent} >>`;
}

test('el sombreado axial con Extend y sh colorea dentro y prolonga los extremos', () => {
  const shading = stream(
    `/ShadingType 2 /ColorSpace /DeviceRGB /Coords [20 50 80 50] /Function 11 0 R /Extend [true true] /Background [0 1 0]`,
    '',
  );
  const result = render({
    content: '/Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [10, shading],
      [11, axialFunction([0, 0, 1], [1, 0, 0])],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 10, 50, BLUE);
  expectRgb(result.surface, 50, 50, [128, 0, 128], 4);
  expectRgb(result.surface, 90, 50, RED);
  expectRgb(result.surface, 50, 10, [128, 0, 128], 4);
});

test('el sombreado axial sin Extend deja sin pintar fuera de los extremos', () => {
  const shading = stream(
    `/ShadingType 2 /ColorSpace /DeviceRGB /Coords [20 50 80 50] /Function 11 0 R /Extend [false false]`,
    '',
  );
  const result = render({
    content: '/Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [10, shading],
      [11, axialFunction([0, 0, 1], [1, 0, 0])],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 10, 50, WHITE);
  expectRgb(result.surface, 50, 50, [128, 0, 128], 4);
  expectRgb(result.surface, 90, 50, WHITE);
});

test('el sombreado radial type 3 interpola entre círculos y respeta Extend', () => {
  const shading = stream(
    `/ShadingType 3 /ColorSpace /DeviceRGB /Coords [50 50 10 50 50 40] /Domain [0 1] /Function 11 0 R /Extend [true false]`,
    '',
  );
  const result = render({
    content: '/Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [10, shading],
      [11, axialFunction([0, 0, 1], [1, 0, 0])],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 50, 50, BLUE);
  expectRgb(result.surface, 75, 50, [128, 0, 128], 5);
  expectRgb(result.surface, 95, 50, WHITE);
});

test('el sombreado type 1 con función muestreada type 0 interpola en dos dimensiones', () => {
  const samples = Uint8Array.of(0, 0, 0, 255, 0, 0, 0, 255, 0, 255, 255, 0);
  const result = render({
    content: '/Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream(
          '/ShadingType 1 /ColorSpace /DeviceRGB /Domain [0 1 0 1] /Matrix [100 0 0 100 0 0] /Function 11 0 R /BBox [0 0 100 100]',
          '',
        ),
      ],
      [
        11,
        stream(
          '/FunctionType 0 /Domain [0 1 0 1] /Range [0 1 0 1 0 1] /Size [2 2] /BitsPerSample 8',
          samples,
        ),
      ],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 25, 75, [64, 191, 0], 3);
  expectRgb(result.surface, 75, 25, [191, 64, 0], 3);
});

test('una función de empalme type 3 y un array de funciones se usan en sombreados', () => {
  const stitch = render({
    content: '/Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream(
          '/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 50 100 50] /Function 11 0 R /Extend [false false]',
          '',
        ),
      ],
      [
        11,
        '<< /FunctionType 3 /Domain [0 1] /Bounds [0.5] /Encode [0 1 0 1] ' +
          '/Functions [12 0 R 13 0 R] >>',
      ],
      [12, axialFunction([0, 0, 1], [0, 1, 0])],
      [13, axialFunction([0, 1, 0], [1, 0, 0])],
    ],
  });
  expect(stitch.problemCount).toBe(0);
  expectRgb(stitch.surface, 25, 50, [0, 128, 128], 4);
  expectRgb(stitch.surface, 75, 50, [128, 128, 0], 4);

  const arrayFunction = render({
    content: '/Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream(
          '/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 50 100 50] /Function [11 0 R 12 0 R 13 0 R]',
          '',
        ),
      ],
      [11, axialFunction([0], [1])],
      [12, axialFunction([1], [0])],
      [13, axialFunction([0], [1])],
    ],
  });
  expect(arrayFunction.problemCount).toBe(0);
  expectRgb(arrayFunction.surface, 25, 50, [65, 190, 65], 4);
  expectRgb(arrayFunction.surface, 75, 50, [193, 62, 193], 4);
});

test('el mosaico coloreado ignora la CTM activa y usa la matriz de la página', () => {
  const page = render({
    content: 'q 2 0 0 2 0 0 cm /Pattern cs /P1 scn 0 0 50 50 re f Q',
    resources: '<< /Pattern << /P1 10 0 R >> >>',
    extraObjects: [[10, tilingPattern('1 0 0 rg 0 0 5 10 re f 0 0 1 rg 5 0 5 10 re f')]],
  });
  expect(page.problemCount).toBe(0);
  expectRgb(page.surface, 2, 50, RED);
  expectRgb(page.surface, 7, 50, BLUE);
  expectRgb(page.surface, 12, 50, RED);
  expectRgb(page.surface, 17, 50, BLUE);
});

test('un mosaico dentro de un form escalado parte del espacio por defecto del form', () => {
  const form = stream(
    '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Resources << /Pattern << /P1 11 0 R >> >>',
    'q 0.5 0 0 0.5 0 0 cm /Pattern cs /P1 scn 0 0 80 80 re f Q',
  );
  const result = render({
    content: 'q 2 0 0 2 0 0 cm /Fm Do Q',
    resources: '<< /XObject << /Fm 10 0 R >> >>',
    extraObjects: [
      [10, form],
      [11, tilingPattern('1 0 0 rg 0 0 5 10 re f 0 0 1 rg 5 0 5 10 re f')],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 7, 40, RED);
  expectRgb(result.surface, 12, 40, BLUE);
  expectRgb(result.surface, 27, 40, RED);
  expectRgb(result.surface, 37, 40, BLUE);
});

test('la matriz del patrón desplaza la fase y usa los recursos propios del patrón', () => {
  const inner = stream('/Type /XObject /Subtype /Form /BBox [0 0 10 10]', '1 0 0 rg 0 0 5 10 re f');
  const pattern = stream(
    '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Matrix [1 0 0 1 5 0] /Resources << /XObject << /Inner 11 0 R >> >>',
    '/Inner Do',
  );
  const result = render({
    content: '/Pattern cs /P1 scn 0 0 100 100 re f',
    resources: '<< /Pattern << /P1 10 0 R >> >>',
    extraObjects: [
      [10, pattern],
      [11, inner],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 7, 50, RED);
  expectRgb(result.surface, 4, 50, WHITE);
  expectRgb(result.surface, 12, 50, WHITE);
  expectRgb(result.surface, 17, 50, RED);
});

test('un mosaico sin color usa el color de scn para relleno, trazo y glifos', () => {
  const pattern = stream(
    '/Type /Pattern /PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10',
    '0 0 5 10 re f',
  );
  const result = render({
    content: '/Pattern cs 0 1 0 /P1 scn 0 0 100 100 re f ' + '0 0 1 rg 20 0 5 10 re f',
    resources: '<< /Pattern << /P1 10 0 R >> >>',
    extraObjects: [[10, pattern]],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 2, 50, GREEN);
  expectRgb(result.surface, 7, 50, WHITE);
  expectRgb(result.surface, 22, 5, BLUE);
});

test('un patrón de sombreado type 2 respeta su matriz y su color de fondo', () => {
  const pattern = '<< /Type /Pattern /PatternType 2 /Matrix [1 0 0 1 20 0] /Shading 11 0 R >>';
  const shading = stream(
    '/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 40 0] /Function 12 0 R /Extend [false false] /Background [0 1 0]',
    '',
  );
  const result = render({
    content: '/Pattern cs /P1 scn 0 0 100 100 re f',
    resources: '<< /Pattern << /P1 10 0 R >> >>',
    extraObjects: [
      [10, pattern],
      [11, shading],
      [12, axialFunction([0, 0, 1], [1, 0, 0])],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 10, 50, GREEN);
  expectRgb(result.surface, 40, 50, [128, 0, 128], 4);
  expectRgb(result.surface, 80, 50, GREEN);
});

test('un patrón sin color en trazo y glifos pinta con el color seleccionado y conserva pageText', () => {
  const pattern = stream(
    '/Type /Pattern /PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10',
    '0 0 5 10 re f',
  );
  const font: EmbeddedFontSpec = {
    name: 'PatternGlyphFont',
    glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
    advances: [500, 900, 800, 700],
    cmaps: [
      {
        platform: 3,
        encoding: 1,
        format: 4,
        mappings: [
          [0x41, 1],
          [0x42, 2],
          [0x43, 3],
        ],
      },
    ],
    encoding: '/WinAnsiEncoding',
    firstChar: 0,
    lastChar: 255,
    defaultWidth: 500,
    widths: { 65: 500, 66: 300, 67: 200 },
  };
  const document = openDocument(
    buildTextPdf({
      fonts: [font],
      mediaBox: '[0 0 100 100]',
      resourcesExtra: '/Pattern << /P1 210 0 R >>',
      extraObjects: [[210, pattern]],
      content:
        '/Pattern cs 1 0 0 /P1 scn 0 0 100 100 re f ' +
        'q 0 1 0 rg 0 20 40 20 re f Q ' +
        '/Pattern CS 0 0 1 /P1 SCN 6 w 0 60 m 100 60 l S ' +
        '/Pattern cs 1 0 0 /P1 scn BT /F1 40 Tf 10 10 Td (A) Tj ET',
    }),
  );
  const result = document.renderPage(0, 100);
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 2, 10, RED);
  expectRgb(result.surface, 7, 10, WHITE);
  expectRgb(result.surface, 2, 30, GREEN);
  expectRgb(result.surface, 2, 60, BLUE);
  expectRgb(result.surface, 7, 60, WHITE);
  expectRgb(result.surface, 12, 20, RED);
  expectRgb(result.surface, 22, 20, RED);
  expect(document.pageText(0).glyphs.map((glyph) => glyph.text)).toEqual(['A']);
});

test('recortes y transparencia se aplican a sombreados y patrones', () => {
  const result = render({
    content:
      '0 0 1 rg 0 0 100 100 re f ' +
      'q /GS gs 0 0 30 100 re W n 1 0 0 rg 0 0 100 100 re f Q ' +
      'q /GS gs /Pattern cs /P1 scn 40 0 20 100 re f Q ' +
      '/Pattern cs /P1 scn 70 0 20 100 re f',
    resources: '<< /ExtGState << /GS 11 0 R >> /Pattern << /P1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream(
          '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources << >>',
          '1 1 1 rg 0 0 10 10 re f',
        ),
      ],
      [11, '<< /Type /ExtGState /ca 0.5 >>'],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 15, 50, [128, 0, 127]);
  expectRgb(result.surface, 50, 50, [128, 128, 255]);
  expectRgb(result.surface, 60, 50, BLUE);
  expectRgb(result.surface, 80, 50, WHITE);
});

test('un flujo de patrón en ciclo se corta y el resto de la página se dibuja', () => {
  const pattern = stream(
    '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources << /Pattern << /Self 10 0 R >> >>',
    '/Pattern cs /Self scn 0 0 10 10 re f',
  );
  const result = render({
    content: '/Pattern cs /P1 scn 0 0 50 50 re f 0 1 0 rg 60 0 20 20 re f',
    resources: '<< /Pattern << /P1 10 0 R >> >>',
    extraObjects: [[10, pattern]],
  });
  expect(result.problemCount).toBeGreaterThanOrEqual(1);
  expectRgb(result.surface, 70, 10, GREEN);
});

test('un patrón truncado o desmesurado avisa y no impide el resto de la página', () => {
  const hugePattern = stream(
    '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 100000000 /YStep 10',
    '1 0 0 rg 0 0 10 10 re f',
  );
  const huge = render({
    content: '/Pattern cs /P1 scn 0 0 100 100 re f 0 1 0 rg 0 0 10 10 re f',
    resources: '<< /Pattern << /P1 10 0 R >> >>',
    extraObjects: [[10, hugePattern]],
  });
  expect(huge.problemCount).toBe(0);
  expectRgb(huge.surface, 5, 5, GREEN);
  expectRgb(huge.surface, 50, 50, WHITE);

  const truncatedFunction = render({
    content: '/Sh1 sh 0 1 0 rg 0 0 10 10 re f',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream('/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Function 11 0 R', ''),
      ],
      [
        11,
        stream(
          '/FunctionType 0 /Domain [0 1] /Range [0 1 0 1 0 1] /Size [8] /BitsPerSample 8',
          Uint8Array.of(0, 1),
        ),
      ],
    ],
  });
  expect(truncatedFunction.problemCount).toBeGreaterThanOrEqual(1);
  expectRgb(truncatedFunction.surface, 5, 5, GREEN);
});

test('una función de empalme que se referencia a sí misma se rechaza sin recursión infinita', () => {
  const result = render({
    content: '/Sh1 sh 0 1 0 rg 0 0 10 10 re f',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream('/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Function 11 0 R', ''),
      ],
      [11, '<< /FunctionType 3 /Domain [0 1] /Bounds [] /Encode [0 1] /Functions [11 0 R] >>'],
    ],
  });
  expect(result.problemCount).toBeGreaterThanOrEqual(1);
  expectRgb(result.surface, 5, 5, GREEN);
});

test('sh respeta el recorte y la transparencia del estado gráfico', () => {
  const result = render({
    content:
      '0 0 1 rg 0 0 100 100 re f q /GS gs 0 0 30 100 re W n /Sh1 sh Q ' + '0 1 0 rg 0 0 10 10 re f',
    resources: '<< /ExtGState << /GS 11 0 R >> /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream(
          '/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Function 12 0 R /Extend [true true]',
          '',
        ),
      ],
      [11, '<< /Type /ExtGState /ca 0.5 >>'],
      [12, axialFunction([1, 0, 0], [1, 0, 0])],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 15, 50, [128, 0, 127]);
  expectRgb(result.surface, 50, 50, BLUE);
  expectRgb(result.surface, 5, 5, GREEN);
});

test('un patrón de sombreado dentro de un form escalado usa la escala del form y no la CTM activa', () => {
  const form = stream(
    '/Type /XObject /Subtype /Form /BBox [0 0 50 50] /Matrix [2 0 0 2 0 0] /Resources << /Pattern << /P 11 0 R >> >>',
    'q 0.5 0 0 0.5 0 0 cm /Pattern cs /P scn 0 0 100 100 re f Q',
  );
  const result = render({
    content: '/Fm Do',
    resources: '<< /XObject << /Fm 10 0 R >> >>',
    extraObjects: [
      [10, form],
      [11, '<< /Type /Pattern /PatternType 2 /Shading 12 0 R >>'],
      [
        12,
        stream(
          '/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 25 0] /Function 13 0 R /Extend [true true]',
          '',
        ),
      ],
      [13, axialFunction([0, 0, 1], [1, 0, 0])],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 10, 50, [51, 0, 204], 4);
  expectRgb(result.surface, 30, 50, [153, 0, 102], 4);
});

test('un mosaico con BBox desplazada respeta sus huecos y se repite cada paso', () => {
  const pattern = stream(
    '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [2 2 8 8] /XStep 10 /YStep 10',
    '1 0 0 rg 0 0 10 10 re f',
  );
  const result = render({
    content: '/Pattern cs /P scn 0 0 100 100 re f',
    resources: '<< /Pattern << /P 10 0 R >> >>',
    extraObjects: [[10, pattern]],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 1, 45, WHITE);
  expectRgb(result.surface, 3, 45, RED);
  expectRgb(result.surface, 7, 45, RED);
  expectRgb(result.surface, 9, 45, WHITE);
  expectRgb(result.surface, 13, 45, RED);
});

test('un patrón sin color con espacio base declarado usa ese espacio', () => {
  const pattern = stream(
    '/Type /Pattern /PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10',
    '0 0 5 10 re f',
  );
  const result = render({
    content: '/Pat cs 0 0 1 /P scn 0 0 100 100 re f',
    resources: '<< /ColorSpace << /Pat [/Pattern /DeviceRGB] >> /Pattern << /P 10 0 R >> >>',
    extraObjects: [[10, pattern]],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 2, 50, BLUE);
  expectRgb(result.surface, 7, 50, WHITE);
});

test('una función muestreada type 0 de 16 bits y una exponencial cuadrática dan el color esperado', () => {
  const sampled = render({
    content: '/Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream('/ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 100 0] /Function 11 0 R', ''),
      ],
      [
        11,
        stream(
          '/FunctionType 0 /Domain [0 1] /Range [0 1] /Size [2] /BitsPerSample 16',
          Uint8Array.of(0, 0, 255, 255),
        ),
      ],
    ],
  });
  expect(sampled.problemCount).toBe(0);
  expectRgb(sampled.surface, 25, 50, [64, 64, 64], 3);

  const quadratic = render({
    content: '/Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream('/ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 100 0] /Function 11 0 R', ''),
      ],
      [11, axialFunction([0], [1], 2)],
    ],
  });
  expect(quadratic.problemCount).toBe(0);
  expectRgb(quadratic.surface, 50, 50, [64, 64, 64], 3);
});

test('un mosaico compartido no contamina la caché entre forms con recursos de respaldo distintos', () => {
  const result = render({
    width: 40,
    height: 20,
    content: '/FmA Do q 1 0 0 1 20 0 cm /FmB Do Q',
    resources: '<< /XObject << /FmA 11 0 R /FmB 12 0 R >> >>',
    extraObjects: [
      [10, tilingPattern('/Box Do')],
      [
        11,
        stream(
          '/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /Pattern << /P 10 0 R >> /XObject << /Box 13 0 R >> >>',
          '/Pattern cs /P scn 0 0 10 10 re f',
        ),
      ],
      [
        12,
        stream(
          '/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /Pattern << /P 10 0 R >> /XObject << /Box 14 0 R >> >>',
          '/Pattern cs /P scn 0 0 10 10 re f',
        ),
      ],
      [13, stream('/Type /XObject /Subtype /Form /BBox [0 0 10 10]', '1 0 0 rg 0 0 10 10 re f')],
      [14, stream('/Type /XObject /Subtype /Form /BBox [0 0 10 10]', '0 1 0 rg 0 0 10 10 re f')],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 5, 5, RED);
  expectRgb(result.surface, 25, 5, GREEN);
  expectRgb(result.surface, 15, 5, WHITE);
});

test('el stream de un patrón usado en varias baldosas se lee y se cobra una sola vez', () => {
  const patternContent = '0 0 10 10 re f';
  const { document, page } = buildContentPage({
    contents: '/Pattern cs /P scn 0 0 10 10 re f',
    resources: '<< /Pattern << /P 10 0 R >> >>',
    extraObjects: [[10, tilingPattern(patternContent)]],
  });
  const sources: PaintSource[] = [];
  const captureTarget: DrawTarget = {
    fillPath(_path, _rule, _matrix, _color, _paint, source) {
      if (source !== undefined) sources.push(source);
    },
    strokePath() {},
    showGlyphs() {},
    drawImage() {},
  };
  const report = interpretPage(document, page, IDENTITY, captureTarget);
  expect(report.problemCount).toBe(0);
  const source = sources[0];
  if (source?.kind !== 'tiling') throw new Error('Falta la fuente del patrón');
  const pattern = source.pattern;
  const emptyTarget: DrawTarget = {
    fillPath() {},
    strokePath() {},
    showGlyphs() {},
    drawImage() {},
  };
  const readStream = spyOn(document, 'readStream');
  try {
    interpretTilingPattern(pattern, emptyTarget, IDENTITY, undefined);
    interpretTilingPattern(pattern, emptyTarget, { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }, undefined);
    const reads = readStream.mock.calls.filter(([stream]) => stream === pattern.stream);
    expect(reads).toHaveLength(1);
    expect(pattern.runtime.patternState.bytes).toBe(encoder.encode(patternContent).length);
  } finally {
    readStream.mockRestore();
  }
});

test('el patrón se compone con la máscara suave del estado gráfico', () => {
  const pattern = stream(
    '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10',
    '1 0 0 rg 0 0 10 10 re f',
  );
  const result = render({
    content: '0 0 1 rg 0 0 100 100 re f /GS gs /Pattern cs /P scn 0 0 100 100 re f',
    resources: '<< /ExtGState << /GS 11 0 R >> /Pattern << /P 10 0 R >> >>',
    extraObjects: [
      [10, pattern],
      [11, '<< /Type /ExtGState /SMask << /S /Alpha /G 12 0 R >> >>'],
      [
        12,
        stream(
          '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /CS /DeviceGray >>',
          '0 0 0 rg 0 0 50 100 re f',
        ),
      ],
    ],
  });
  expect(result.problemCount).toBe(0);
  expectRgb(result.surface, 20, 50, RED);
  expectRgb(result.surface, 70, 50, BLUE);
});

function radialPage(coords: string): ReturnType<typeof render> {
  return render({
    content: '/Sh1 sh',
    resources: '<< /Shading << /Sh1 10 0 R >> >>',
    extraObjects: [
      [
        10,
        stream(
          `/ShadingType 3 /ColorSpace /DeviceRGB /Coords [${coords}] /Function 11 0 R /Extend [false false]`,
          '',
        ),
      ],
      [11, axialFunction([0, 0, 1], [1, 0, 0])],
    ],
  });
}

test('un radial de radio constante pinta también el círculo inicial', () => {
  const { surface } = radialPage('30 50 20 70 50 20');

  expectRgb(surface, 12, 50, [16, 0, 239]);
  expectRgb(surface, 45, 50, [226, 0, 29]);
  expectRgb(surface, 55, 50, [35, 0, 220]);
  expectRgb(surface, 88, 50, [245, 0, 10]);
  expectRgb(surface, 50, 75, WHITE);
});

test('un radial cónico extendido no pinta donde el radio sería negativo', () => {
  const extended = (coords: string): Surface =>
    render({
      content: '/Sh1 sh',
      resources: '<< /Shading << /Sh1 10 0 R >> >>',
      extraObjects: [
        [
          10,
          stream(
            `/ShadingType 3 /ColorSpace /DeviceRGB /Coords [${coords}] /Function 11 0 R /Extend [true true]`,
            '',
          ),
        ],
        [11, axialFunction([0, 0, 1], [1, 0, 0])],
      ],
    }).surface;

  expectRgb(extended('40 50 5 60 50 10'), 5, 50, WHITE);
  expectRgb(extended('40 50 5 60 50 10'), 95, 50, RED);
  expectRgb(extended('60 50 5 40 50 10'), 95, 50, WHITE);
});

test('veinticuatro patrones anidados llegan a pintar el más hondo', () => {
  const depth = 24;
  const box = '/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 100 100] /XStep 100 /YStep 100';
  const extraObjects = Array.from({ length: depth }, (_, index): readonly [number, PdfFixture] => [
    10 + index,
    index === depth - 1
      ? stream(`${box} /Resources << >>`, '1 0 0 rg 0 0 100 100 re f')
      : stream(
          `${box} /Resources << /Pattern << /P ${11 + index} 0 R >> >>`,
          '/Pattern cs /P scn 0 0 100 100 re f',
        ),
  ]);
  const result = render({
    content: '/Pattern cs /P scn 0 0 100 100 re f',
    resources: '<< /Pattern << /P 10 0 R >> >>',
    extraObjects,
  });

  expect(result.problems).toEqual([]);
  expectRgb(result.surface, 50, 50, RED);
});
