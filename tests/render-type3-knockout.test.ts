import { describe, expect, test } from 'bun:test';
import type { DrawTarget } from '../src/content/draw-target.ts';
import { openDocument } from '../src/render/open-document.ts';
import { form, stream } from './page-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';
import {
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  interpretTextPdf,
  SQUARE_GLYPH,
} from './text-fixtures.ts';

const PAGE_SIDE = 100;
const CHANNELS = 4;
const TOLERANCE = 1;
const GLYPH_ROW = 69;

const FONT: EmbeddedFontSpec = {
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
  cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0x41, 1]] }],
  encoding: '/WinAnsiEncoding',
};

type Rgb = readonly [number, number, number];

type Objects = readonly (readonly [number, PdfFixture])[];

function type3Font(
  names = '/sq',
  procedures = '/sq 11 0 R',
  width = 500,
): readonly [number, PdfFixture] {
  const last = 64 + names.split('/').length - 1;
  return [
    10,
    `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 500 500] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${procedures} >> /Encoding << /Differences [65 ${names}] >> /FirstChar 65 /LastChar ${last} /Widths [${Array(
      last - 64,
    )
      .fill(width)
      .join(' ')}] >>`,
  ];
}

function type3Pdf(content: string, objects: Objects, resources = ''): Uint8Array {
  return buildTextPdf({
    fonts: [FONT],
    content,
    mediaBox: `[0 0 ${PAGE_SIDE} ${PAGE_SIDE}]`,
    resourcesExtra: `/Font << /F1 100 0 R /T 10 0 R >> /ExtGState << /GS << /ca 0.5 /CA 0.5 >> >> ${resources}`,
    extraObjects: objects,
  });
}

function expectRow(
  bytes: Uint8Array,
  samples: readonly (readonly [number, Rgb])[],
  side = PAGE_SIDE,
  row = GLYPH_ROW,
): void {
  const { surface, problems } = openDocument(bytes).renderPage(0, side);
  expect(problems).toEqual([]);
  for (const [x, expected] of samples) {
    const index = (row * surface.width + x) * CHANNELS;
    for (let channel = 0; channel < 3; channel++) {
      const actual = surface.pixels[index + channel] ?? -1;
      expect(Math.abs(actual - (expected[channel] ?? 0))).toBeLessThanOrEqual(TOLERANCE);
    }
  }
}

const SHOW_TYPE3 = 'BT /T 40 Tf 20 20 Td (A) Tj ET';
const GROUP = '/BBox [0 0 500 500] /Group << /S /Transparency';

describe('glifos Type 3 fuera del objeto de texto', () => {
  test('un grupo no aislado con Multiply se funde con lo que hay debajo', () => {
    const bytes = type3Pdf(
      `1 0 0 rg 0 0 100 100 re f ${SHOW_TYPE3}`,
      [
        type3Font(),
        [11, stream('500 0 d0 /X Do')],
        [
          12,
          form(
            '/M gs 0 0 1 rg 0 0 500 500 re f',
            `${GROUP} /I false >> /Resources << /ExtGState << /M << /BM /Multiply >> >> >>`,
          ),
        ],
      ],
      '/XObject << /X 12 0 R >>',
    );
    expectRow(bytes, [[30, [0, 0, 0]]]);
  });

  test('las pinturas translúcidas de un CharProc se componen entre sí', () => {
    const bytes = type3Pdf(SHOW_TYPE3, [
      type3Font(),
      [11, stream('500 0 d0 1 0 0 rg 0 0 500 500 re f /GS gs 0 0 1 rg 0 0 500 500 re f')],
    ]);
    expectRow(bytes, [[30, [128, 0, 128]]]);
  });

  test('un B dentro de un CharProc no forma un objeto', () => {
    const bytes = type3Pdf(SHOW_TYPE3, [
      type3Font(),
      [11, stream('500 0 d0 /GS gs 0 0 1 rg 1 0 0 RG 200 w 0 0 500 500 re B')],
    ]);
    expectRow(bytes, [[21, [191, 64, 128]]]);
  });

  test('tampoco un texto en modo 2 dentro de un CharProc', () => {
    const bytes = type3Pdf(SHOW_TYPE3, [
      type3Font(),
      [11, stream('500 0 d0 /GS gs 0 0 1 rg 1 0 0 RG 200 w BT 2 Tr /F1 1000 Tf (A) Tj ET')],
    ]);
    expectRow(bytes, [[21, [191, 64, 128]]]);
  });

  test('muchos glifos con grupos grandes no agotan la memoria de la página', () => {
    const bytes = type3Pdf(
      `BT /T 200 Tf 0 0 Td (${'A'.repeat(26)}) Tj (B) Tj ET`,
      [
        type3Font('/sq /b', '/sq 11 0 R /b 14 0 R', 0),
        [11, stream('0 0 d0 /X Do')],
        [12, form('1 0 0 rg 0 0 10 10 re f', `${GROUP} /I true >>`)],
        [13, form('0 0 1 rg 0 0 500 500 re f', `${GROUP} /I true >>`)],
        [14, stream('0 0 d0 /Y Do')],
      ],
      '/XObject << /X 12 0 R /Y 13 0 R >>',
    );
    expectRow(bytes, [[500, [0, 0, 255]]], 1000, 500);
  }, 60_000);

  test('el texto normal de antes y de después sigue siendo un solo objeto', () => {
    const content =
      '/GS gs BT /F1 40 Tf 20 20 Td (A) Tj /T 40 Tf (A) Tj /F1 40 Tf 10 0 Td (A) Tj ET';
    const bytes = type3Pdf(content, [type3Font(), [11, stream('500 0 d0 0 0 500 500 re f')]]);
    expectRow(bytes, [
      [25, [127, 127, 127]],
      [35, [127, 127, 127]],
      [45, [64, 64, 64]],
      [55, [127, 127, 127]],
    ]);
  });

  test('el objeto suspendido se reanuda aunque el CharProc falle', () => {
    const bytes = type3Pdf('/GS gs BT /F1 40 Tf 20 20 Td (A) Tj /T 40 Tf (A) Tj ET', [
      type3Font(),
      [11, stream('500 0 d0 0 0 500 500 re f')],
    ]);
    const events: string[] = [];
    const target: DrawTarget = {
      fillPath() {
        throw new Error('glifo roto');
      },
      strokePath() {},
      showGlyphs() {},
      drawImage() {},
      beginObject() {
        events.push('abrir');
      },
      endObject() {
        events.push('cerrar');
      },
      suspendObject() {
        events.push('suspender');
        return () => events.push('reanudar');
      },
    };
    expect(() => interpretTextPdf(bytes, target)).toThrow('glifo roto');
    expect(events).toEqual(['abrir', 'suspender', 'reanudar', 'cerrar']);
  });
});
