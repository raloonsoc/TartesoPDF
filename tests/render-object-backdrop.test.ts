import { describe, expect, test } from 'bun:test';
import type { GlyphRun } from '../src/content/draw-target.ts';
import { IDENTITY } from '../src/content/matrix.ts';
import { createTransparentSurface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { createRasterTarget } from '../src/render/raster-target.ts';
import { form, openPage, type PageSpec, renderSpec } from './page-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';
import {
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  interpretTextPdf,
  SQUARE_GLYPH,
} from './text-fixtures.ts';

const CHANNELS = 4;
const TOLERANCE = 1;
const HALF = '/ca 0.5 /CA 0.5';
const SQUARE = '0 0 1 rg 1 0 0 RG 20 w 20 20 60 60 re';
const HALF_STATE = `<< /ExtGState << /GS << ${HALF} >> >> >>`;

const FONT: EmbeddedFontSpec = {
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
  cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0x41, 1]] }],
  encoding: '/WinAnsiEncoding',
};

type Rgb = readonly [number, number, number];

function expectClose(actual: ArrayLike<number>, expected: Rgb): void {
  for (let channel = 0; channel < 3; channel++) {
    expect(Math.abs((actual[channel] ?? -1) - (expected[channel] ?? 0))).toBeLessThanOrEqual(
      TOLERANCE,
    );
  }
}

function expectSpec(spec: PageSpec, samples: readonly (readonly [number, number, Rgb])[]): void {
  const { colorAt, problems } = renderSpec(spec);
  expect(problems).toEqual([]);
  for (const [x, y, expected] of samples) expectClose(colorAt(x, y), expected);
}

function textBytes(
  content: string,
  resources = '',
  objects: readonly (readonly [number, PdfFixture])[] = [],
): Uint8Array {
  return buildTextPdf({
    fonts: [FONT, FONT],
    content,
    mediaBox: '[0 0 100 100]',
    resourcesExtra: `/ExtGState << /GS << ${HALF} >> /Off << /TK false >> >> ${resources}`,
    extraObjects: objects,
  });
}

function expectText(bytes: Uint8Array, samples: readonly (readonly [number, Rgb])[]): void {
  const { surface, problems } = openPageBytes(bytes);
  expect(problems).toEqual([]);
  for (const [x, expected] of samples) {
    const index = (69 * surface.width + x) * CHANNELS;
    expectClose(surface.pixels.subarray(index, index + 3), expected);
  }
}

function openPageBytes(bytes: Uint8Array) {
  return openDocument(bytes).renderPage(0, 100);
}

describe('glifos opacos seguidos de translúcidos', () => {
  const first = 'BT /F1 40 Tf 20 20 Td 1 0 0 rg (A) Tj';
  const second = '0 0 1 rg 0 0 1 RG 10 0 Td (A) Tj';
  const cases: readonly (readonly [string, string])[] = [
    ['con gs dentro del BT', `${first} /GS gs ${second} ET`],
    ['al cambiar de fuente', `${first} /GS gs /F2 40 Tf ${second} ET`],
    ['con q y Q', `${first} q /GS gs ${second} Q ET`],
  ];

  for (const [name, content] of cases) {
    test(`el translúcido sustituye al opaco ${name}`, () => {
      expectText(textBytes(content), [
        [25, [255, 0, 0]],
        [35, [127, 127, 255]],
        [45, [127, 127, 255]],
      ]);
    });
  }
});

describe('grupos knockout con opacidad nula o parcial', () => {
  const masks: readonly (readonly [string, string])[] = [
    ['de luminosidad', '/SMask << /S /Luminosity /G 11 0 R >>'],
    ['alfa', '/SMask << /S /Alpha /G 12 0 R >>'],
  ];

  function knockoutPage(isolated: boolean, parameters: string): PageSpec {
    return {
      content: '/X Do',
      resources: '<< /XObject << /X 10 0 R >> >>',
      objects: [
        [
          10,
          form(
            `/GS gs ${SQUARE} B`,
            `/BBox [0 0 100 100] /Group << /S /Transparency /K true /I ${isolated} >> /Resources << /ExtGState << /GS << ${parameters} >> >> >>`,
          ),
        ],
        [
          11,
          form(
            '0.502 g 0 0 100 100 re f',
            '/BBox [0 0 100 100] /Group << /S /Transparency /CS /DeviceGray >>',
          ),
        ],
        [
          12,
          form(
            '/GS gs 0 0 100 100 re f',
            `/BBox [0 0 100 100] /Group << /S /Transparency >> /Resources ${HALF_STATE}`,
          ),
        ],
      ],
    };
  }

  for (const isolated of [true, false]) {
    for (const [name, parameters] of masks) {
      test(`con máscara ${name} e /I ${isolated} el trazo tapa el relleno`, () => {
        expectSpec(knockoutPage(isolated, parameters), [
          [25, 50, [255, 127, 127]],
          [50, 50, [127, 127, 255]],
        ]);
      });
    }

    test(`con /CA 0 e /I ${isolated} el trazo invisible recorta el relleno`, () => {
      expectSpec(knockoutPage(isolated, '/CA 0'), [
        [25, 50, [255, 255, 255]],
        [50, 50, [0, 0, 255]],
      ]);
    });
  }
});

describe('objetos compuestos con recorte parcial', () => {
  const content = `25.5 0 50 100 re W n /GS gs ${SQUARE} B`;

  test('el recorte se aplica al objeto entero y no a cada pintura', () => {
    expectSpec({ content, resources: HALF_STATE }, [[25, 50, [255, 191, 191]]]);
  });

  test('también dentro de un grupo knockout', () => {
    expectSpec(
      {
        content: '/X Do',
        resources: '<< /XObject << /X 10 0 R >> >>',
        objects: [
          [
            10,
            form(
              content,
              `/BBox [0 0 100 100] /Group << /S /Transparency /K true >> /Resources ${HALF_STATE}`,
            ),
          ],
        ],
      },
      [[25, 50, [255, 191, 191]]],
    );
  });
});

describe('cobertura de un grupo con un objeto recortado a medias', () => {
  const groups = (inner: string): PageSpec => ({
    content: '/X Do',
    resources: '<< /XObject << /X 10 0 R >> >>',
    objects: [
      [
        10,
        form(
          '0 1 0 rg 0 0 100 100 re f /Y Do',
          '/BBox [0 0 100 100] /Group << /S /Transparency /I true /K true >> /Resources << /XObject << /Y 11 0 R >> >>',
        ),
      ],
      [
        11,
        form(
          inner,
          `/BBox [0 0 100 100] /Group << /S /Transparency /I true >> /Resources ${HALF_STATE}`,
        ),
      ],
    ],
  });

  test('el recorte cuenta una sola vez para el relleno y el trazo de un B', () => {
    expectSpec(groups(`22.5 0 50 100 re W n /GS gs ${SQUARE} B`), [[22, 50, [128, 191, 64]]]);
  });

  test('y para dos glifos solapados', () => {
    const inner = '35.5 0 50 100 re W n /GS gs 0 0 1 rg BT /F1 40 Tf 20 20 Td [(A) 250 (A)] TJ ET';
    const spec = groups(inner);
    const resources = `<< /Font << /F1 100 0 R >> /ExtGState << /GS << ${HALF} >> >> >>`;
    const bytes = buildTextPdf({
      fonts: [FONT],
      content: spec.content ?? '',
      mediaBox: '[0 0 100 100]',
      resourcesExtra: '/XObject << /X 10 0 R >>',
      extraObjects: (spec.objects ?? []).map(([number, fixture]) =>
        number === 11
          ? [
              number,
              form(
                inner,
                `/BBox [0 0 100 100] /Group << /S /Transparency /I true >> /Resources ${resources}`,
              ),
            ]
          : [number, fixture],
      ),
    });
    expectText(bytes, [[35, [64, 191, 128]]]);
  });
});

describe('memoria de los objetos compuestos', () => {
  const PAGE_B = '0 0 1 rg 1 0 0 RG 20 w 0 0 100 100 re B';

  function expectWholeSquare(side: number, spec: PageSpec): void {
    const { surface, problems } = openPage(spec).renderPage(0, side);
    expect(problems).toEqual([]);
    for (const row of [0.3, 0.5, 0.75]) {
      const index = (Math.floor(row * side) * side + Math.floor(0.05 * side)) * CHANNELS;
      expectClose(surface.pixels.subarray(index, index + 3), [255, 127, 127]);
    }
  }

  test('un B translúcido a toda página de más de 18 megapíxeles sale entero', () => {
    expectWholeSquare(4400, { content: `/GS gs ${PAGE_B}`, resources: HALF_STATE });
  }, 60_000);

  test('cada grupo devuelve su memoria al cerrarse', () => {
    expectWholeSquare(600, {
      content: 'q 1 g 0 0 100 100 re f Q /X Do '.repeat(20),
      resources: '<< /XObject << /X 10 0 R >> >>',
      objects: [
        [
          10,
          form(
            `/GS gs ${PAGE_B}`,
            `/BBox [0 0 100 100] /Group << /S /Transparency >> /Resources ${HALF_STATE}`,
          ),
        ],
      ],
    });
  }, 60_000);

  test('sin memoria se compone sin sustituir, sin perder nada y con un aviso', () => {
    const surface = createTransparentSurface(100, 100);
    const messages: string[] = [];
    const target = createRasterTarget(surface, undefined, (message) => messages.push(message), 0);
    const rectangle = {
      verbs: Uint8Array.of(0, 1, 1, 1, 4),
      points: Float64Array.of(20, 20, 80, 20, 80, 80, 20, 80),
    };
    const paint = { alpha: 0.5, blendMode: 'normal', softMask: undefined } as const;
    for (let repeat = 0; repeat < 2; repeat++) {
      target.beginObject?.();
      target.fillPath(rectangle, 'nonzero', IDENTITY, { red: 0, green: 0, blue: 255 }, paint);
      target.fillPath(rectangle, 'nonzero', IDENTITY, { red: 255, green: 0, blue: 0 }, paint);
      target.endObject?.();
    }
    expect(surface.pixels[(50 * 100 + 50) * CHANNELS + 3]).toBeGreaterThan(230);
    expect(messages).toHaveLength(1);
  });
});

function captureRun(content: string): GlyphRun {
  const runs: GlyphRun[] = [];
  interpretTextPdf(textBytes(content), {
    fillPath() {},
    strokePath() {},
    showGlyphs(run) {
      runs.push(run);
    },
    drawImage() {},
  });
  const [run] = runs;
  if (run === undefined) throw new Error('Se esperaba una tirada de glifos');
  return run;
}

describe('glifos sueltos de una página densa', () => {
  const DENSE_PAINTS = 100_000;

  function paintOverlapped(dense: boolean): number {
    const run = captureRun('/Off gs /GS gs BT /F1 1 Tf 20 20 Td (AA) Tj ET');
    const surface = createTransparentSurface(4, 4);
    const target = createRasterTarget(surface);
    const nothing = { verbs: new Uint8Array(0), points: new Float64Array(0) };
    const black = { red: 0, green: 0, blue: 0 };
    for (let paint = 0; dense && paint < DENSE_PAINTS; paint++) {
      target.fillPath(nothing, 'nonzero', IDENTITY, black);
    }
    target.showGlyphs({
      ...run,
      matrix: IDENTITY,
      textMatrix: { ...IDENTITY, e: 1, f: 1 },
      offsets: Float64Array.of(0, 0),
      fontSize: 2,
      separateGlyphObjects: true,
    });
    let alpha = 0;
    for (let index = 3; index < surface.pixels.length; index += CHANNELS) {
      alpha += surface.pixels[index] ?? 0;
    }
    return alpha;
  }

  test('cada uno se compone aparte igual que en una página normal', () => {
    const expected = paintOverlapped(false);

    expect(expected).toBeGreaterThan(0);
    expect(Math.abs(paintOverlapped(true) - expected)).toBeLessThanOrEqual(CHANNELS);
  });
});

describe('cierre de los objetos compuestos', () => {
  test('un error en un glifo con /TK false no deja su objeto abierto', () => {
    const run = captureRun('/Off gs /GS gs BT 2 Tr /F1 40 Tf 20 20 Td (A) Tj ET');
    const surface = createTransparentSurface(100, 100);
    const target = createRasterTarget(surface);
    const failing: GlyphRun = {
      ...run,
      stroke: {
        color: { red: 0, green: 0, blue: 0 },
        get style(): never {
          throw new Error('glifo roto');
        },
      },
    };
    expect(() => target.showGlyphs(failing)).toThrow('glifo roto');
    const rectangle = {
      verbs: Uint8Array.of(0, 1, 1, 1, 4),
      points: Float64Array.of(20, 20, 80, 20, 80, 80, 20, 80),
    };
    const paint = { alpha: 0.5, blendMode: 'normal', softMask: undefined } as const;
    for (let repeat = 0; repeat < 2; repeat++) {
      target.fillPath(rectangle, 'nonzero', IDENTITY, { red: 0, green: 0, blue: 0 }, paint);
    }
    expect(surface.pixels[(50 * 100 + 50) * CHANNELS + 3]).toBeGreaterThan(180);
  });

  function openObjects(content: string): number {
    let open = 0;
    interpretTextPdf(textBytes(content), {
      fillPath() {},
      strokePath() {},
      showGlyphs() {},
      drawImage() {},
      beginObject() {
        open += 1;
      },
      endObject() {
        open -= 1;
      },
    });
    return open;
  }

  test('un BT raíz sin ET cierra su objeto', () => {
    expect(openObjects('/GS gs BT /F1 40 Tf 20 20 Td (A) Tj')).toBe(0);
  });

  test('una cadena truncada dentro de un BT también lo cierra', () => {
    expect(openObjects('/GS gs BT /F1 40 Tf 20 20 Td (A) Tj (truncada')).toBe(0);
  });
});

describe('sobreimpresión con fusión no lineal', () => {
  test('un borde a medio cubrir es la media de sus dos zonas', () => {
    const resources = '<< /ExtGState << /GS << /ca 0.5 /CA 0.5 /OP true /BM /Difference >> >> >>';
    const content = '0.502 g 0 0 100 100 re f /GS gs 0 g 1 G 19 w 20 20 60 60 re B';
    expectSpec({ content, resources }, [[29, 50, [128, 128, 128]]]);
  });
});
