import { describe, expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import {
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  interpretTextPdf,
  SQUARE_GLYPH,
} from './text-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';

const PAGE_SIDE = 100;
const CHANNELS = 4;
const TOLERANCE = 1;
const HALF = '/ca 0.5 /CA 0.5';
const WHITE = [255, 255, 255] as const;
const GRAY = [127, 127, 127] as const;
const DARK = [64, 64, 64] as const;

const FONT: EmbeddedFontSpec = {
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
  cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0x41, 1]] }],
  encoding: '/WinAnsiEncoding',
};

type Sample = readonly [number, readonly [number, number, number]];

type TextSpec = {
  readonly content: string;
  readonly state?: string;
  readonly resources?: string;
  readonly objects?: readonly (readonly [number, PdfFixture])[];
};

function expectRow(spec: TextSpec, samples: readonly Sample[]): void {
  const bytes = buildTextPdf({
    fonts: [FONT],
    content: spec.content,
    mediaBox: `[0 0 ${PAGE_SIDE} ${PAGE_SIDE}]`,
    resourcesExtra: `/ExtGState << /GS << ${spec.state ?? HALF} >> /Off << /TK false >> >> ${spec.resources ?? ''}`,
    ...(spec.objects === undefined ? {} : { extraObjects: spec.objects }),
  });
  const { surface, problems } = openDocument(bytes).renderPage(0, PAGE_SIDE);
  expect(problems).toEqual([]);
  for (const [x, expected] of samples) {
    const index = ((PAGE_SIDE - 1 - 30) * PAGE_SIDE + x) * CHANNELS;
    for (let channel = 0; channel < 3; channel++) {
      const actual = surface.pixels[index + channel] ?? -1;
      expect(Math.abs(actual - (expected[channel] ?? 0))).toBeLessThanOrEqual(TOLERANCE);
    }
  }
}

const OVERLAPPING = '/F1 40 Tf 20 20 Td [(A) 250 (A)] TJ';

describe('text knockout', () => {
  test('dos glifos solapados de un mismo texto no se oscurecen', () => {
    expectRow({ content: `/GS gs BT ${OVERLAPPING} ET` }, [
      [25, GRAY],
      [35, GRAY],
      [45, GRAY],
      [55, WHITE],
    ]);
  });

  test('el ámbito es el objeto de texto entero, con varios Tj', () => {
    expectRow({ content: '/GS gs BT /F1 40 Tf 20 20 Td (A) Tj 10 0 Td (A) Tj ET' }, [[35, GRAY]]);
  });

  test('dos objetos de texto sí se componen entre sí', () => {
    const content = '/GS gs BT /F1 40 Tf 20 20 Td (A) Tj ET BT /F1 40 Tf 30 20 Td (A) Tj ET';
    expectRow({ content }, [
      [25, GRAY],
      [35, DARK],
    ]);
  });

  test('el glifo posterior sustituye al anterior donde se solapan', () => {
    const content = '/GS gs BT /F1 40 Tf 20 20 Td 1 0 0 rg (A) Tj 0 0 1 rg 10 0 Td (A) Tj ET';
    expectRow({ content }, [
      [25, [255, 127, 127]],
      [35, [127, 127, 255]],
    ]);
  });

  test('con /TK false los glifos se componen uno a uno', () => {
    expectRow({ content: `/Off gs /GS gs BT ${OVERLAPPING} ET` }, [
      [25, GRAY],
      [35, DARK],
    ]);
  });

  test('alcanza a un relleno con patrón', () => {
    const content = `/GS gs /Pattern cs /P scn BT ${OVERLAPPING} ET`;
    const resources = '/Pattern << /P 10 0 R >>';
    const pattern =
      '<< /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [0 0 0] /C1 [0 0 0] /N 1 >> >> >>';
    expectRow({ content, resources, objects: [[10, pattern]] }, [[35, GRAY]]);
  });

  test('un BT sin ET no arrastra el objeto a lo que se pinta fuera del Form', () => {
    const resources = '/XObject << /Fm 10 0 R >>';
    const form: PdfFixture = {
      dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 100 100]',
      data: new TextEncoder().encode('BT /F1 40 Tf 20 20 Td (A) Tj'),
    };
    const content = '/GS gs /Fm Do BT /F1 40 Tf 30 20 Td (A) Tj ET';
    expectRow({ content, resources, objects: [[10, form]] }, [[35, DARK]]);
  });
});

function countTextObjects(content: string, state: string = HALF): number {
  const bytes = buildTextPdf({
    fonts: [FONT],
    content,
    resourcesExtra: `/ExtGState << /GS << ${state} >> >>`,
  });
  let begun = 0;
  let open = 0;
  interpretTextPdf(bytes, {
    fillPath() {},
    strokePath() {},
    showGlyphs() {},
    drawImage() {},
    beginObject() {
      begun += 1;
      open += 1;
    },
    endObject() {
      open -= 1;
    },
  });
  expect(open).toBe(0);
  return begun;
}

describe('coste del text knockout', () => {
  test('un texto opaco no crea ningún objeto compuesto', () => {
    const opaque = '/ca 1 /CA 1 /BM /Normal /SMask /None';
    expect(countTextObjects(`/GS gs BT ${OVERLAPPING} 2 Tr (A) Tj ET`, opaque)).toBe(0);
  });

  test('con transparencia declarada, el texto opaco no abre ninguno si nada la activa antes del ET', () => {
    expect(countTextObjects(`BT ${OVERLAPPING} ET /GS gs`)).toBe(0);
    expect(countTextObjects(`BT ${OVERLAPPING} (gs \\) gs) Tj <67> Tj /gs 1 Tf %gs\n ET`)).toBe(0);
  });

  test('con transparencia declarada, el texto opaco abre uno si puede activarse antes del ET', () => {
    expect(countTextObjects(`BT ${OVERLAPPING} /GS gs ET`)).toBe(1);
    expect(countTextObjects(`q BT ${OVERLAPPING} Q ET`)).toBe(1);
    expect(countTextObjects(`BT ${OVERLAPPING} (ET) Tj <</A(ET)>> gs ET`)).toBe(1);
    expect(countTextObjects(`BT ${OVERLAPPING}`)).toBe(1);
  });

  test('de una lista de /BM cuenta el primer modo reconocido, como al pintar', () => {
    const declared = (modes: string) =>
      countTextObjects(`BT ${OVERLAPPING} /GS gs ET`, `/BM ${modes}`);
    expect(declared('[/Normal /Multiply]')).toBe(0);
    expect(declared('[/Inventado /Multiply]')).toBe(1);
  });

  test('un nombre de /BM desconocido cuenta como Normal, como al pintar', () => {
    expect(countTextObjects(`BT ${OVERLAPPING} /GS gs ET`, '/BM /Inventado')).toBe(0);
  });

  test('un texto translúcido abre uno solo por objeto de texto', () => {
    expect(countTextObjects(`/GS gs BT ${OVERLAPPING} (A) Tj ET`)).toBe(1);
  });
});

describe('modos de texto que rellenan y trazan', () => {
  const colors = '0 0 1 rg 1 0 0 RG 8 w';
  const stroked: readonly Sample[] = [
    [18, [255, 127, 127]],
    [22, [255, 127, 127]],
    [30, [127, 127, 255]],
  ];

  for (const mode of [2, 6]) {
    test(`en el modo ${mode} el trazo no deja ver el relleno`, () => {
      expectRow(
        { content: `/GS gs ${colors} BT ${mode} Tr /F1 40 Tf 20 20 Td (A) Tj ET` },
        stroked,
      );
    });

    test(`en el modo ${mode} sigue siendo un objeto con /TK false`, () => {
      expectRow(
        { content: `/Off gs /GS gs ${colors} BT ${mode} Tr /F1 40 Tf 20 20 Td (A) Tj ET` },
        stroked,
      );
    });
  }

  test('con /TK false dos glifos trazados se componen entre sí', () => {
    const content = `/Off gs /GS gs 0 g 0 G 2 w BT 2 Tr ${OVERLAPPING} ET`;
    expectRow({ content }, [[35, DARK]]);
  });

  test('avisa de un /TK que no es un booleano', () => {
    const bytes = buildTextPdf({
      fonts: [FONT],
      content: '/GS gs',
      resourcesExtra: '/ExtGState << /GS << /TK 3 >> >>',
    });
    const { problems } = openDocument(bytes).renderPage(0, PAGE_SIDE);
    expect(problems).toEqual(['Valor inválido para /TK en el estado gráfico /GS']);
  });
});

test('un diccionario con cadenas no engaña a la búsqueda de cambios de estado', () => {
  for (const text of ['(> ET )', '(ET)', '<4554>']) {
    expectRow(
      {
        content: `BT /F1 40 Tf 20 20 Td /Span << /ActualText ${text} >> BDC (A) Tj EMC /GS gs 10 0 Td (A) Tj ET`,
      },
      [[35, GRAY]],
    );
  }
});
