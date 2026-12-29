import { describe, expect, test } from 'bun:test';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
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

type PageOptions = {
  readonly width?: number;
  readonly height?: number;
  readonly resources?: string;
  readonly extraObjects?: readonly (readonly [number, PdfFixture])[];
};

function buildPdf(content: string, options: PageOptions = {}): Uint8Array {
  const width = options.width ?? 40;
  const height = options.height ?? 40;
  const resources = options.resources === undefined ? '' : ` /Resources ${options.resources}`;
  const objects = new Map<number, PdfFixture>([
    [1, CATALOG],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /MediaBox [0 0 ${width} ${height}]${resources} /Contents 4 0 R >>`],
    [4, { dictionary: '', data: encoder.encode(content) }],
  ]);
  for (const [number, object] of options.extraObjects ?? []) objects.set(number, object);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function form(content: string, dictionary = ''): PdfFixture {
  return {
    dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 40 40]${dictionary}`,
    data: encoder.encode(content),
  };
}

function pixel(surface: Surface, x: number, y: number): readonly [number, number, number] {
  const index = (y * surface.width + x) * 4;
  return [
    surface.pixels[index] ?? -1,
    surface.pixels[index + 1] ?? -1,
    surface.pixels[index + 2] ?? -1,
  ];
}

function pdfPixel(surface: Surface, x: number, y: number): readonly [number, number, number] {
  return pixel(surface, Math.floor(x), surface.height - 1 - Math.floor(y));
}

function expectRgb(
  surface: Surface,
  x: number,
  y: number,
  expected: readonly [number, number, number],
  tolerance = 2,
): void {
  const actual = pdfPixel(surface, x, y);
  expect(Math.abs(actual[0] - expected[0])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actual[1] - expected[1])).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actual[2] - expected[2])).toBeLessThanOrEqual(tolerance);
}

function render(bytes: Uint8Array, longSide = 40) {
  return openDocument(bytes).renderPage(0, longSide);
}

describe('opacidad /ca y /CA', () => {
  test('aplica ca al relleno y CA al trazo, y q/Q restaura ambos', () => {
    const bytes = buildPdf(
      'q /GS gs 0 0 1 rg 0 0 20 20 re f 1 0 0 RG 4 w 25 10 m 35 10 l S Q ' +
        '0 1 0 rg 0 20 20 20 re f 0 0 1 RG 4 w 25 28 m 35 28 l S',
      {
        resources: '<< /ExtGState << /GS 10 0 R >> >>',
        extraObjects: [[10, '<< /Type /ExtGState /ca 0.5 /CA 0.25 /BM /Normal >>']],
      },
    );
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 10, [128, 128, 255]);
    expectRgb(result.surface, 30, 10, [255, 191, 191]);
    expectRgb(result.surface, 10, 30, [0, 255, 0]);
    expectRgb(result.surface, 30, 28, [0, 0, 255]);
  });

  test('una opacidad fuera de rango se satura a 0 o 1 sin romper la página', () => {
    const bytes = buildPdf('q /GS gs 1 0 0 rg 0 0 20 40 re f Q 0 0 1 rg 20 0 20 40 re f', {
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [[10, '<< /Type /ExtGState /ca 2 >>']],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 10, [255, 0, 0]);
    expectRgb(result.surface, 30, 10, [0, 0, 255]);
  });

  test('ca también se aplica a imágenes', () => {
    const bytes = buildPdf('q /GS gs 20 0 0 20 0 0 cm /Im Do Q', {
      width: 20,
      height: 20,
      resources: '<< /ExtGState << /GS 10 0 R >> /XObject << /Im 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /ca 0.5 /CA 1 >>'],
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8',
            data: Uint8Array.of(255, 0, 0),
          },
        ],
      ],
    });
    const result = render(bytes, 20);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 10, [255, 128, 128]);
  });

  test('la fusión /BM también se aplica a imágenes', () => {
    const bytes = buildPdf('1 1 0 rg 0 0 20 20 re f q /GS gs 20 0 0 20 0 0 cm /Im Do Q', {
      width: 20,
      height: 20,
      resources: '<< /ExtGState << /GS 10 0 R >> /XObject << /Im 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /BM /Multiply >>'],
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8',
            data: Uint8Array.of(0, 0, 255),
          },
        ],
      ],
    });
    const result = render(bytes, 20);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 10, [0, 0, 0]);
  });
});

describe('modos de fusión en la página', () => {
  const CASES: readonly (readonly [string, readonly [number, number, number]])[] = [
    ['Normal', [0.5, 0.25, 0.75]],
    ['Multiply', [0.125, 0.125, 0.5625]],
    ['Screen', [0.625, 0.625, 0.9375]],
    ['Overlay', [0.25, 0.25, 0.875]],
    ['Darken', [0.25, 0.25, 0.75]],
    ['Lighten', [0.5, 0.5, 0.75]],
    ['ColorDodge', [0.5, 0.666667, 1]],
    ['ColorBurn', [0, 0, 0.666667]],
    ['HardLight', [0.25, 0.25, 0.875]],
    ['SoftLight', [0.25, 0.375, 0.808013]],
    ['Difference', [0.25, 0.25, 0]],
    ['Exclusion', [0.5, 0.5, 0.375]],
    ['Hue', [0.5725, 0.3225, 0.8225]],
    ['Saturation', [0.25, 0.5, 0.75]],
    ['Color', [0.5725, 0.3225, 0.8225]],
    ['Luminosity', [0.1775, 0.4275, 0.6775]],
  ];

  test.each(CASES)('el modo /BM /%s da el color de la fórmula de la norma', (name, expected) => {
    const bytes = buildPdf(
      '0.25 0.5 0.75 rg 0 0 40 40 re f 0.5 0.25 0.75 rg /GS gs 0 0 40 40 re f',
      {
        resources: '<< /ExtGState << /GS 10 0 R >> >>',
        extraObjects: [[10, `<< /Type /ExtGState /BM /${name} >>`]],
      },
    );
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(
      result.surface,
      20,
      20,
      [
        Math.round((expected[0] ?? 0) * 255),
        Math.round((expected[1] ?? 0) * 255),
        Math.round((expected[2] ?? 0) * 255),
      ],
      2,
    );
  });

  test('un array /BM usa la primera alternativa reconocida', () => {
    const bytes = buildPdf(
      '0.25 0.5 0.75 rg 0 0 40 40 re f 0.5 0.25 0.75 rg /GS gs 0 0 40 40 re f',
      {
        resources: '<< /ExtGState << /GS 10 0 R >> >>',
        extraObjects: [[10, '<< /Type /ExtGState /BM [/Desconocido /Multiply /Screen] >>']],
      },
    );
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, [32, 32, 143]);
  });

  test('un modo desconocido cae a Normal y anota un problema sin perder el resto', () => {
    const bytes = buildPdf(
      '0.25 0.5 0.75 rg 0 0 40 40 re f 0.5 0.25 0.75 rg /GS gs 0 0 40 40 re f ' +
        '0 1 0 rg 0 0 10 10 re f',
      {
        resources: '<< /ExtGState << /GS 10 0 R >> >>',
        extraObjects: [[10, '<< /Type /ExtGState /BM /Inventado >>']],
      },
    );
    const result = render(bytes);
    expect(result.problemCount).toBe(1);
    expectRgb(result.surface, 20, 20, [128, 64, 191]);
    expectRgb(result.surface, 5, 5, [0, 255, 0]);
  });

  test('la página aislada no mezcla con el papel blanco', () => {
    const bytes = buildPdf('0 0 1 rg /GS gs 0 0 40 40 re f', {
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [[10, '<< /Type /ExtGState /BM /Difference >>']],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, [0, 0, 255]);
  });
});

describe('grupos de transparencia', () => {
  test('un grupo aislado a media opacidad no deja ver el solape de dos figuras', () => {
    const bytes = buildPdf('q /GS gs /Fm Do Q', {
      resources: '<< /ExtGState << /GS 10 0 R >> /XObject << /Fm 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /ca 0.5 /BM /Normal >>'],
        [
          11,
          form(
            '1 0 0 rg 0 0 20 40 re f 0 0 1 rg 10 0 20 40 re f',
            ' /Group << /S /Transparency /I true /K false >>',
          ),
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 5, 20, [255, 128, 128]);
    expectRgb(result.surface, 15, 20, [128, 128, 255]);
    expectRgb(result.surface, 25, 20, [128, 128, 255]);
    expectRgb(result.surface, 35, 20, [255, 255, 255]);
  });

  test('un grupo no aislado mezcla sus figuras con el fondo y luego aplica su opacidad', () => {
    const bytes = buildPdf('1 1 0 rg 0 0 40 40 re f q /GS gs /Fm Do Q', {
      resources: '<< /ExtGState << /GS 10 0 R >> /XObject << /Fm 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /ca 0.5 /BM /Normal >>'],
        [11, form('0 0 1 rg 0 0 20 40 re f', ' /Group << /S /Transparency /I false /K false >>')],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 5, 20, [128, 128, 128]);
    expectRgb(result.surface, 30, 20, [255, 255, 0]);
  });

  test('un grupo no aislado permite mezclar por Multiply con el fondo y fuera del grupo no toca', () => {
    const bytes = buildPdf('1 1 0 rg 0 0 40 40 re f q /GSout gs /Fm Do Q', {
      resources: '<< /ExtGState << /GSout 10 0 R /GSin 12 0 R >> /XObject << /Fm 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /ca 1 /BM /Multiply >>'],
        [
          11,
          form(
            '/GSin gs 0 0 1 rg 0 0 20 40 re f',
            ' /Group << /S /Transparency /I false /K false >> /Resources << /ExtGState << /GSin 12 0 R >> >>',
          ),
        ],
        [12, '<< /Type /ExtGState /ca 1 /BM /Normal >>'],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 5, 20, [0, 0, 0]);
    expectRgb(result.surface, 30, 20, [255, 255, 0]);
  });

  test('un grupo knockout reemplaza el solape en vez de acumular las dos figuras', () => {
    const bytes = buildPdf('q /GSop gs /Fm Do Q', {
      resources: '<< /ExtGState << /GSop 10 0 R >> /XObject << /Fm 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /ca 1 /BM /Normal >>'],
        [12, '<< /Type /ExtGState /ca 0.5 /BM /Normal >>'],
        [
          11,
          form(
            '/Half gs 1 0 0 rg 0 0 25 40 re f 0 0 1 rg 15 0 25 40 re f',
            ' /Group << /S /Transparency /I true /K true >> /Resources << /ExtGState << /Half 12 0 R >> >>',
          ),
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 5, 20, [255, 128, 128]);
    expectRgb(result.surface, 20, 20, [128, 128, 255]);
  });

  test('sin knockout el grupo aislado acumula el alfa de las figuras solapadas', () => {
    const bytes = buildPdf('q /GSop gs /Fm Do Q', {
      resources: '<< /ExtGState << /GSop 10 0 R >> /XObject << /Fm 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /ca 1 /BM /Normal >>'],
        [12, '<< /Type /ExtGState /ca 0.5 /BM /Normal >>'],
        [
          11,
          form(
            '/Half gs 1 0 0 rg 0 0 25 40 re f 0 0 1 rg 15 0 25 40 re f',
            ' /Group << /S /Transparency /I true /K false >> /Resources << /ExtGState << /Half 12 0 R >> >>',
          ),
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, [128, 64, 191]);
  });

  test('un grupo no aislado con knockout compone cada figura contra el fondo inicial', () => {
    const bytes = buildPdf('1 1 0 rg 0 0 40 40 re f q /GSop gs /Fm Do Q', {
      resources: '<< /ExtGState << /GSop 10 0 R >> /XObject << /Fm 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /ca 1 /BM /Normal >>'],
        [12, '<< /Type /ExtGState /ca 0.5 /BM /Normal >>'],
        [
          11,
          form(
            '/Half gs 1 0 0 rg 0 0 25 40 re f 0 0 1 rg 15 0 25 40 re f',
            ' /Group << /S /Transparency /I false /K true >> /Resources << /ExtGState << /Half 12 0 R >> >>',
          ),
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 5, 20, [255, 128, 0]);
    expectRgb(result.surface, 20, 20, [128, 128, 128]);
    expectRgb(result.surface, 30, 20, [128, 128, 128]);
  });

  test.each([true, false])(
    'un grupo hijo no aislado con BM Normal dentro de un padre knockout (%s) sustituye el solape respecto al fondo inicial',
    (parentIsolated) => {
      const parentIsolation = parentIsolated ? '/I true' : '/I false';
      const bytes = buildPdf('1 1 0 rg 0 0 40 40 re f /Padre Do', {
        resources: '<< /XObject << /Padre 11 0 R >> >>',
        extraObjects: [
          [12, '<< /Type /ExtGState /ca 0.5 /BM /Normal >>'],
          [14, '<< /Type /ExtGState /ca 1 /BM /Normal >>'],
          [
            11,
            form(
              '/Half gs 1 0 0 rg 0 0 40 40 re f /Normal gs /Hijo Do',
              ` /Group << /S /Transparency ${parentIsolation} /K true >> /Resources << /ExtGState << /Half 12 0 R /Normal 14 0 R >> /XObject << /Hijo 13 0 R >> >>`,
            ),
          ],
          [
            13,
            form(
              '/Half gs 0 0 1 rg 20 0 20 40 re f',
              ' /Group << /S /Transparency /I false /K false >> /Resources << /ExtGState << /Half 12 0 R >> >>',
            ),
          ],
        ],
      });
      const result = render(bytes);
      expect(result.problemCount).toBe(0);
      expectRgb(result.surface, 10, 20, [255, 128, 0]);
      expectRgb(result.surface, 30, 20, [128, 128, 128]);
    },
  );

  test('un borde fraccional directo en knockout conserva la parte no cubierta de la figura anterior', () => {
    const bytes = buildPdf('0.4 0.6 0.8 rg 0 0 40 40 re f /Padre Do', {
      resources: '<< /XObject << /Padre 11 0 R >> >>',
      extraObjects: [
        [
          11,
          form(
            '1 0 0 rg 0 0 25 40 re f 0 1 0 rg 20.5 0 19.5 40 re f',
            ' /Group << /S /Transparency /I true /K true >>',
          ),
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, [128, 128, 0]);
  });

  test.each([
    { parentIsolated: true, childIsolated: false },
    { parentIsolated: true, childIsolated: true },
    { parentIsolated: false, childIsolated: false },
    { parentIsolated: false, childIsolated: true },
  ])(
    'un grupo hijo (padre aislado=$parentIsolated, hijo aislado=$childIsolated) transmite su borde fraccional al knockout',
    ({ parentIsolated, childIsolated }) => {
      const bytes = buildPdf('0.4 0.6 0.8 rg 0 0 40 40 re f /Padre Do', {
        resources: '<< /XObject << /Padre 11 0 R >> >>',
        extraObjects: [
          [
            11,
            form(
              '1 0 0 rg 0 0 25 40 re f /Hijo Do',
              ` /Group << /S /Transparency /I ${parentIsolated} /K true >> /Resources << /XObject << /Hijo 13 0 R >> >>`,
            ),
          ],
          [
            13,
            form(
              '0 1 0 rg 20.5 0 19.5 40 re f',
              ` /Group << /S /Transparency /I ${childIsolated} /K false >>`,
            ),
          ],
        ],
      });
      const result = render(bytes);
      expect(result.problemCount).toBe(0);
      expectRgb(result.surface, 20, 20, [128, 128, 0]);
      expectRgb(result.surface, 10, 20, [255, 0, 0]);
      expectRgb(result.surface, 35, 20, [0, 255, 0]);
    },
  );

  test.each([true, false])(
    'un hijo con geometría completa y ca 0.5 sigue sustituyendo todo el solape en knockout (padre aislado=%s)',
    (parentIsolated) => {
      const bytes = buildPdf('0.4 0.6 0.8 rg 0 0 40 40 re f /Padre Do', {
        resources: '<< /XObject << /Padre 11 0 R >> >>',
        extraObjects: [
          [12, '<< /Type /ExtGState /ca 0.5 >>'],
          [
            11,
            form(
              '1 0 0 rg 0 0 25 40 re f /Hijo Do',
              ` /Group << /S /Transparency /I ${parentIsolated} /K true >> /Resources << /XObject << /Hijo 13 0 R >> >>`,
            ),
          ],
          [
            13,
            form(
              '/Half gs 0 1 0 rg 15 0 25 40 re f',
              ' /Group << /S /Transparency /I false /K false >> /Resources << /ExtGState << /Half 12 0 R >> >>',
            ),
          ],
        ],
      });
      const result = render(bytes);
      expect(result.problemCount).toBe(0);
      expectRgb(result.surface, 20, 20, [51, 204, 102]);
    },
  );

  test('una imagen con máscara suave parcial en knockout retiene la parte de la figura anterior según la máscara', () => {
    const bytes = buildPdf('0.4 0.6 0.8 rg 0 0 40 40 re f /Padre Do', {
      resources: '<< /XObject << /Padre 11 0 R >> >>',
      extraObjects: [
        [
          11,
          form(
            '1 0 0 rg 0 0 25 40 re f q 40 0 0 40 0 0 cm /Im Do Q',
            ' /Group << /S /Transparency /I true /K true >> /Resources << /XObject << /Im 14 0 R >> >>',
          ),
        ],
        [
          14,
          {
            dictionary:
              '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 15 0 R',
            data: Uint8Array.of(0, 255, 0),
          },
        ],
        [
          15,
          {
            dictionary:
              '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
            data: Uint8Array.of(128),
          },
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, [128, 128, 0]);
  });

  test('el estado gráfico de un form con grupo no se filtra tras Do', () => {
    const bytes = buildPdf('/Fm Do 0 1 0 rg 0 0 10 10 re f', {
      resources: '<< /ExtGState << /GS 10 0 R >> /XObject << /Fm 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /ca 0.5 /BM /Multiply >>'],
        [
          11,
          form(
            '/GS gs 1 0 0 rg 0 20 10 20 re f',
            ' /Group << /S /Transparency /I true >> /Resources << /ExtGState << /GS 10 0 R >> >>',
          ),
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 5, 30, [255, 128, 128]);
    expectRgb(result.surface, 5, 5, [0, 255, 0]);
  });

  test('el grupo respeta la CTM, el /Matrix del form, su /BBox y el recorte vigente', () => {
    const bytes = buildPdf(
      '1 1 0 rg 0 0 40 40 re f 10 0 30 40 re W n q 2 0 0 2 5 0 cm /GS gs /Fm Do Q',
      {
        resources: '<< /ExtGState << /GS 10 0 R >> /XObject << /Fm 11 0 R >> >>',
        extraObjects: [
          [10, '<< /Type /ExtGState /ca 1 /BM /Normal >>'],
          [
            11,
            {
              dictionary:
                '/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Matrix [1 0 0 1 2 0] /Group << /S /Transparency /I true /K true >>',
              data: encoder.encode('1 0 0 rg 0 0 10 10 re f 0 1 0 rg 0 0 2 10 re f'),
            },
          ],
        ],
      },
    );
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 11, 10, [0, 255, 0]);
    expectRgb(result.surface, 14, 10, [255, 0, 0]);
    expectRgb(result.surface, 31, 10, [255, 255, 0]);
    expectRgb(result.surface, 7, 10, [255, 255, 0]);
    expectRgb(result.surface, 20, 25, [255, 255, 0]);
  });

  test('el estado de opacidad y fusión no sobrevive al Q que envuelve el Do', () => {
    const bytes = buildPdf(
      '0.25 0.5 0.75 rg 0 0 40 40 re f q /GS gs /Fm Do Q 0.5 0.25 0.75 rg 20 0 20 40 re f',
      {
        resources: '<< /ExtGState << /GS 10 0 R >> /XObject << /Fm 11 0 R >> >>',
        extraObjects: [
          [10, '<< /Type /ExtGState /ca 0.5 /BM /Multiply >>'],
          [11, form('0 0 1 rg 0 0 20 40 re f', ' /Group << /S /Transparency /I true >>')],
        ],
      },
    );
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 5, 20, [32, 64, 191]);
    expectRgb(result.surface, 30, 20, [128, 64, 191]);
  });

  test('un form sin /Group hereda la opacidad y fusiona cada figura por separado', () => {
    const bytes = buildPdf('/GS gs /Fm Do', {
      resources: '<< /ExtGState << /GS 10 0 R >> /XObject << /Fm 11 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /ca 0.5 /BM /Normal >>'],
        [11, form('1 0 0 rg 0 0 25 40 re f 0 0 1 rg 15 0 25 40 re f', '')],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, [128, 64, 191]);
  });
});

describe('máscaras suaves /SMask', () => {
  test('la máscara propia de una imagen sustituye a la del estado solo durante Do', () => {
    const bytes = buildPdf(
      '0 0 1 rg 0 0 40 40 re f /GS gs q 40 0 0 40 0 0 cm /Im Do Q 0 1 0 rg 0 0 40 40 re f',
      {
        resources: '<< /ExtGState << /GS 10 0 R >> /XObject << /Im 12 0 R >> >>',
        extraObjects: [
          [10, '<< /SMask << /S /Alpha /G 11 0 R >> /ca 0.5 >>'],
          [11, form('q Q', ' /Group << /S /Transparency /CS /DeviceRGB >>')],
          [
            12,
            {
              dictionary:
                '/Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 13 0 R',
              data: Uint8Array.of(255, 0, 0),
            },
          ],
          [
            13,
            {
              dictionary:
                '/Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
              data: Uint8Array.of(128),
            },
          ],
        ],
      },
    );
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, [64, 0, 191]);
  });

  test.each(['Alpha', 'Luminosity'])(
    '/TR transforma la máscara %s, también fuera de la caja del grupo',
    (subtype) => {
      const group = ' /Group << /S /Transparency /CS /DeviceGray >>';
      const bytes = buildPdf('/GS gs 1 0 0 rg 0 0 40 40 re f', {
        resources: '<< /ExtGState << /GS 10 0 R >> >>',
        extraObjects: [
          [10, `<< /SMask << /S /${subtype} /G 11 0 R /TR 12 0 R >> >>`],
          [
            11,
            {
              dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 30 40]${group}`,
              data: encoder.encode('1 g 0 0 20 40 re f'),
            },
          ],
          [
            12,
            {
              dictionary: '/FunctionType 4 /Domain [0 1] /Range [0 1]',
              data: encoder.encode('{ 1 exch sub }'),
            },
          ],
        ],
      });
      const result = render(bytes);

      expect(result.problems).toEqual([]);
      expectRgb(result.surface, 10, 20, [255, 255, 255]);
      expectRgb(result.surface, 25, 20, [255, 0, 0]);
      expectRgb(result.surface, 35, 20, [255, 0, 0]);
    },
  );

  test.each(['', ' /TR /Identity', ' /TR << /FunctionType 2 /Domain [0 1] /N 1 >>'])(
    'una máscara de luminosidad vale lo que su /BC fuera de la caja del grupo%s',
    (transfer) => {
      const bytes = buildPdf('/GS gs 1 0 0 rg 0 0 40 40 re f', {
        resources: '<< /ExtGState << /GS 10 0 R >> >>',
        extraObjects: [
          [10, `<< /SMask << /S /Luminosity /G 11 0 R /BC [1]${transfer} >> >>`],
          [
            11,
            {
              dictionary:
                '/Type /XObject /Subtype /Form /BBox [0 0 20 40] /Group << /S /Transparency /CS /DeviceGray >>',
              data: encoder.encode('0 g 0 0 10 40 re f'),
            },
          ],
        ],
      });
      const result = render(bytes);

      expect(result.problems).toEqual([]);
      expectRgb(result.surface, 5, 20, [255, 255, 255]);
      expectRgb(result.surface, 15, 20, [255, 0, 0]);
      expectRgb(result.surface, 30, 20, [255, 0, 0]);
    },
  );

  test('/TR admite una función exponencial', () => {
    const bytes = buildPdf('/GS gs 1 0 0 rg 0 0 40 40 re f', {
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [
        [
          10,
          '<< /SMask << /S /Alpha /G 11 0 R /TR << /FunctionType 2 /Domain [0 1] /N 1 /C0 [0] /C1 [0.2] >> >> >>',
        ],
        [11, form('0 0 40 40 re f', ' /Group << /S /Transparency /CS /DeviceGray >>')],
      ],
    });
    const result = render(bytes);

    expect(result.problems).toEqual([]);
    expectRgb(result.surface, 20, 20, [255, 204, 204]);
  });

  test('una transferencia no admitida avisa y conserva la máscara previa', () => {
    const bytes = buildPdf('/GS gs 1 0 0 rg 0 0 40 40 re f', {
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [
        [10, '<< /SMask << /S /Alpha /G 11 0 R /TR 12 0 R >> >>'],
        [11, form('q Q', ' /Group << /S /Transparency /CS /DeviceGray >>')],
        [
          12,
          {
            dictionary: '/FunctionType 4 /Domain [0 1 0 1] /Range [0 1]',
            data: encoder.encode('{ pop }'),
          },
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problems[0]).toContain('/TR');
    expectRgb(result.surface, 20, 20, [255, 0, 0]);
  });

  test('máscara Alpha usa el canal alfa del grupo', () => {
    const bytes = buildPdf('q /GS gs 1 0 0 rg 0 0 40 40 re f Q', {
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /SMask << /S /Alpha /G 11 0 R >> >>'],
        [12, '<< /Type /ExtGState /ca 0.5 >>'],
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceGray >> /Resources << /ExtGState << /Half 12 0 R >> >>',
            data: encoder.encode('/Half gs 0 0 0 rg 0 0 40 40 re f'),
          },
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, [255, 128, 128]);
  });

  test('máscara Alpha de media caja deja el resto sin pintar', () => {
    const bytes = buildPdf('q /GS gs 1 0 0 rg 0 0 40 40 re f Q', {
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /SMask << /S /Alpha /G 11 0 R >> >>'],
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceGray >>',
            data: encoder.encode('0 0 0 rg 0 0 20 40 re f'),
          },
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 20, [255, 0, 0]);
    expectRgb(result.surface, 30, 20, [255, 255, 255]);
  });

  test('máscara Luminosity usa la luminosidad del grupo sobre el fondo /BC', () => {
    const gray = buildPdf('q /GS gs 1 0 0 rg 0 0 40 40 re f Q', {
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /SMask << /S /Luminosity /G 11 0 R /BC [0 0 0] >> >>'],
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceRGB >>',
            data: encoder.encode('0.5 0.5 0.5 rg 0 0 40 40 re f'),
          },
        ],
      ],
    });
    const grayResult = render(gray);
    expect(grayResult.problemCount).toBe(0);
    expectRgb(grayResult.surface, 20, 20, [255, 128, 128]);

    const backdrop = buildPdf('q /GS gs 1 0 0 rg 0 0 40 40 re f Q', {
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /SMask << /S /Luminosity /G 11 0 R /BC [1 1 1] >> >>'],
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceRGB >>',
            data: encoder.encode('0 0 0 rg 0 0 20 40 re f'),
          },
        ],
      ],
    });
    const backdropResult = render(backdrop);
    expect(backdropResult.problemCount).toBe(0);
    expectRgb(backdropResult.surface, 10, 20, [255, 255, 255]);
    expectRgb(backdropResult.surface, 30, 20, [255, 0, 0]);
  });

  test('el color de respaldo /BC funciona con DeviceGray y DeviceRGB', () => {
    const cases = [
      { space: 'DeviceGray', backdrop: '[0.5]', expected: [255, 128, 128] as const },
      { space: 'DeviceRGB', backdrop: '[1 0 0]', expected: [255, 179, 179] as const },
    ];
    for (const entry of cases) {
      const bytes = buildPdf('q /GS gs 1 0 0 rg 0 0 40 40 re f Q', {
        resources: '<< /ExtGState << /GS 10 0 R >> >>',
        extraObjects: [
          [
            10,
            `<< /Type /ExtGState /SMask << /S /Luminosity /G 11 0 R /BC ${entry.backdrop} >> >>`,
          ],
          [
            11,
            {
              dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /${entry.space} >>`,
              data: encoder.encode(''),
            },
          ],
        ],
      });
      const result = render(bytes);
      expect(result.problemCount).toBe(0);
      expectRgb(result.surface, 20, 20, entry.expected);
    }
  });

  test('el espacio /CS del grupo de máscara hereda los recursos del llamador cuando /G omite /Resources', () => {
    const bytes = buildPdf('/Fm Do', {
      resources: '<< /XObject << /Fm 11 0 R >> >>',
      extraObjects: [
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Resources << /ExtGState << /GS 12 0 R >> /ColorSpace << /CS1 /DeviceGray >> >>',
            data: encoder.encode('/GS gs 1 0 0 rg 0 0 40 40 re f'),
          },
        ],
        [12, '<< /Type /ExtGState /SMask << /S /Luminosity /G 13 0 R /BC [0.5] >> >>'],
        [
          13,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /CS1 >>',
            data: encoder.encode(''),
          },
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 20, [255, 128, 128]);
  });

  test('/SMask /None quita la máscara y Q restaura la máscara anterior', () => {
    const bytes = buildPdf(
      '/GS gs q /GSNone gs 0 0 1 rg 20 0 20 40 re f Q ' +
        '0 1 0 rg 20 0 20 40 re f 1 0 0 rg 0 0 20 40 re f',
      {
        resources: '<< /ExtGState << /GS 10 0 R /GSNone 12 0 R >> >>',
        extraObjects: [
          [10, '<< /Type /ExtGState /SMask << /S /Alpha /G 11 0 R >> >>'],
          [12, '<< /Type /ExtGState /SMask /None >>'],
          [
            11,
            {
              dictionary:
                '/Type /XObject /Subtype /Form /BBox [0 0 20 40] /Group << /S /Transparency /CS /DeviceGray >>',
              data: encoder.encode('0 0 0 rg 0 0 20 40 re f'),
            },
          ],
        ],
      },
    );
    const result = render(bytes);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 20, [255, 0, 0]);
    expectRgb(result.surface, 30, 20, [0, 0, 255]);
  });

  test('una máscara suave sigue la CTM y el /Matrix del form en su /BBox', () => {
    const bytes = buildPdf('q 1 0 0 1 10 5 cm /GS gs 1 0 0 rg 0 0 60 60 re f Q', {
      width: 60,
      height: 60,
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /SMask << /S /Alpha /G 11 0 R >> >>'],
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Matrix [1 0 0 1 5 0] /Group << /S /Transparency /CS /DeviceGray >>',
            data: encoder.encode('0 0 0 rg 0 0 20 20 re f'),
          },
        ],
      ],
    });
    const result = render(bytes, 60);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 20, 10, [255, 0, 0], 2);
    expectRgb(result.surface, 30, 20, [255, 255, 255], 2);
    expectRgb(result.surface, 16, 6, [255, 0, 0], 2);
    expectRgb(result.surface, 12, 10, [255, 255, 255], 2);
  });

  test('una máscara malformada anota un problema y deja dibujar el resto de la página', () => {
    const cases = [
      '<< /Type /ExtGState /SMask << /S /Alpha >> >>',
      '<< /Type /ExtGState /SMask << /S /Rara /G 11 0 R >> >>',
      '<< /Type /ExtGState /SMask << /S /Luminosity /G 11 0 R /BC [0 0] >> >>',
      '<< /Type /ExtGState /SMask 42 >>',
    ];
    for (const gs of cases) {
      const bytes = buildPdf('q /GS gs 1 0 0 rg 0 0 20 40 re f Q 0 1 0 rg 0 0 10 10 re f', {
        resources: '<< /ExtGState << /GS 10 0 R >> >>',
        extraObjects: [
          [10, gs],
          [
            11,
            {
              dictionary:
                '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceRGB >>',
              data: encoder.encode('1 1 1 rg 0 0 40 40 re f'),
            },
          ],
        ],
      });
      const result = render(bytes);
      expect(result.problemCount).toBeGreaterThanOrEqual(1);
      expectRgb(result.surface, 10, 20, [255, 0, 0]);
      expectRgb(result.surface, 5, 5, [0, 255, 0]);
    }
  });

  test('una máscara que se referencia a sí misma se rechaza sin perder el resto', () => {
    const bytes = buildPdf('q /GS gs 1 0 0 rg 0 0 20 40 re f Q 0 1 0 rg 0 0 10 10 re f', {
      resources: '<< /ExtGState << /GS 10 0 R >> >>',
      extraObjects: [
        [10, '<< /Type /ExtGState /SMask << /S /Alpha /G 11 0 R >> >>'],
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceGray >> /Resources << /ExtGState << /GS 10 0 R >> >>',
            data: encoder.encode('/GS gs 1 1 1 rg 0 0 40 40 re f'),
          },
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBeGreaterThanOrEqual(1);
    expectRgb(result.surface, 10, 20, [255, 0, 0]);
    expectRgb(result.surface, 5, 5, [0, 255, 0]);
  });
});

describe('texto transparente', () => {
  const TEXT_FONT: EmbeddedFontSpec = {
    name: 'TransparencyTextFont',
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

  test('ca, la máscara y el grupo se aplican al texto y pageText sigue extrayéndolo', () => {
    const bytes = buildTextPdf({
      fonts: [TEXT_FONT],
      mediaBox: '[0 0 40 40]',
      content: '/GS gs /Fm Do',
      resourcesExtra: '/ExtGState << /GS 210 0 R >> /XObject << /Fm 200 0 R >>',
      extraObjects: [
        [210, '<< /Type /ExtGState /ca 0.5 >>'],
        [
          200,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /I true >>',
            data: encoder.encode('1 0 0 rg BT /F1 20 Tf 1 0 0 1 5 5 Td (A) Tj ET'),
          },
        ],
      ],
    });
    const document = openDocument(bytes);
    const result = document.renderPage(0, 40);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 10, 10, [255, 128, 128]);
    const text = document.pageText(0).glyphs;
    expect(text.map((item) => item.text)).toEqual(['A']);
    expect(text[0]?.x).toBe(5);
    expect(text[0]?.y).toBe(5);
  });

  test('la opacidad de trazo de texto usa CA y no ca', () => {
    const bytes = buildTextPdf({
      fonts: [TEXT_FONT],
      mediaBox: '[0 0 40 40]',
      content: '/GS gs 4 w BT /F1 20 Tf 2 Tr 1 0 0 RG 0 0 1 rg 1 0 0 1 5 5 Td (A) Tj ET',
      resourcesExtra: '/ExtGState << /GS 210 0 R >>',
      extraObjects: [[210, '<< /Type /ExtGState /ca 1 /CA 0.5 >>']],
    });
    const result = openDocument(bytes).renderPage(0, 40);
    expect(result.problemCount).toBe(0);
    expectRgb(result.surface, 4, 10, [255, 128, 128]);
    expectRgb(result.surface, 10, 10, [0, 0, 255]);
  });
});

describe('límites de transparencia', () => {
  test('el anidamiento excesivo de grupos se corta y el resto de la página se dibuja', () => {
    const objects: [number, PdfFixture][] = [
      [1, CATALOG],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [
        3,
        '<< /Type /Page /MediaBox [0 0 20 20] /Resources << /XObject << /F0 20 0 R >> >> /Contents 4 0 R >>',
      ],
      [4, { dictionary: '', data: encoder.encode('/F0 Do 0 1 0 rg 0 0 20 20 re f') }],
      [10, '<< /Type /ExtGState /ca 1 /BM /Normal >>'],
    ];
    const depth = 40;
    for (let index = 0; index < depth; index++) {
      const hasNext = index + 1 < depth;
      const resources = hasNext
        ? ` /Resources << /XObject << /F${index + 1} ${21 + index} 0 R >> >>`
        : '';
      const content = hasNext ? `/F${index + 1} Do` : '0 0 1 rg 0 0 20 20 re f';
      objects.push([
        20 + index,
        {
          dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 20 20] /Group << /S /Transparency /I true >>${resources}`,
          data: encoder.encode(content),
        },
      ]);
    }
    const bytes = buildClassicPdf(new Map(objects), '/Root 1 0 R');
    const result = render(bytes, 20);
    expect(result.problemCount).toBeGreaterThanOrEqual(1);
    expectRgb(result.surface, 10, 10, [0, 255, 0]);
  });

  test('un grupo roto no impide que el resto de la página se dibuje', () => {
    const bytes = buildPdf('/Roto Do 0 1 0 rg 0 0 20 20 re f', {
      resources: '<< /XObject << /Roto 11 0 R >> >>',
      extraObjects: [
        [
          11,
          {
            dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group 7',
            data: encoder.encode('1 0 0 rg 0 0 40 40 re f'),
          },
        ],
      ],
    });
    const result = render(bytes);
    expect(result.problemCount).toBeGreaterThanOrEqual(1);
    expectRgb(result.surface, 10, 10, [0, 255, 0]);
  });
});

test('cuarenta grupos seguidos a página entera se pintan todos', () => {
  const side = 1200;
  const count = 40;
  const names = Array.from({ length: count }, (_, index) => index);
  const extraObjects = names.map((index): readonly [number, PdfFixture] => [
    10 + index,
    {
      dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency >>`,
      data: encoder.encode(`1 0 0 rg 0 ${index} 40 1 re f`),
    },
  ]);
  const resources = `<< /XObject << ${names.map((index) => `/G${index} ${10 + index} 0 R`).join(' ')} >> >>`;
  const content = names.map((index) => `/G${index} Do`).join('\n');
  const result = openDocument(buildPdf(content, { resources, extraObjects })).renderPage(0, side);

  expect(result.problems).toEqual([]);
  for (const index of names) {
    expect(pixel(result.surface, side / 2, side - (index + 0.5) * (side / count))).toEqual([
      255, 0, 0,
    ]);
  }
});

test.each([
  ['cada una entre q y Q', (index: number) => `q /M${index} gs 0 ${index} 40 1 re f Q`],
  ['una detrás de otra', (index: number) => `/M${index} gs 0 ${index} 40 1 re f`],
])('cuarenta máscaras suaves a página entera, %s, se aplican todas', (_, paint) => {
  const side = 1200;
  const count = 40;
  const names = Array.from({ length: count }, (_value, index) => index);
  const extraObjects = names.map((index): readonly [number, PdfFixture] => [
    10 + index,
    {
      dictionary:
        '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceGray >>',
      data: encoder.encode('1 g 0 0 20 40 re f'),
    },
  ]);
  const states = names.map(
    (index) => `/M${index} << /SMask << /S /Luminosity /G ${10 + index} 0 R >> >>`,
  );
  const resources = `<< /ExtGState << ${states.join(' ')} >> >>`;
  const content = `1 0 0 rg\n${names.map(paint).join('\n')}`;
  const result = openDocument(buildPdf(content, { resources, extraObjects })).renderPage(0, side);

  expect(result.problems).toEqual([]);
  for (const index of names) {
    const y = side - (index + 0.5) * (side / count);
    expect(pixel(result.surface, side / 4, y)).toEqual([255, 0, 0]);
    expect(pixel(result.surface, (3 * side) / 4, y)).toEqual([255, 255, 255]);
  }
});
