import { expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const SIDE = 40;
const WHITE = [255, 255, 255];
const HALF_LEVEL = 127;
const MASKED_BLACK = '/G gs 0 g 0 0 40 40 re f';

type Scene = {
  readonly content: string;
  readonly mask?: string;
  readonly maskExtra?: string;
  readonly resources?: string;
  readonly objects?: readonly (readonly [number, PdfFixture])[];
};

function form(content: string, resources = '<< >>'): PdfFixture {
  return {
    dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceCMYK >> /Resources ${resources}`,
    data: encoder.encode(content),
  };
}

function render(scene: Scene, x = 20, y = 20): number[] {
  const { content, mask = '', maskExtra = '', resources = '', objects = [] } = scene;
  const shared = `<< /XObject << /F 6 0 R /I 7 0 R >> /Pattern << /P 8 0 R >> >>`;
  const all = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 40 40] /Contents 4 0 R /Resources << /ExtGState << /G << /SMask << /S /Luminosity /G 5 0 R ${maskExtra} >> >> >> /XObject << /F 6 0 R /I 7 0 R >> /Pattern << /P 8 0 R >> ${resources} >> >>`,
    ],
    [4, { dictionary: '', data: encoder.encode(content) }],
    [5, form(mask, shared)],
    [6, form('0 0 0 1 k 0 0 40 40 re f')],
    [
      7,
      {
        dictionary:
          '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceCMYK /BitsPerComponent 8',
        data: Uint8Array.of(0, 0, 0, 255),
      },
    ],
    [
      8,
      {
        dictionary:
          '/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 40 40] /XStep 40 /YStep 40 /Resources << >>',
        data: encoder.encode('0 0 0 1 k 0 0 40 40 re f'),
      },
    ],
    ...objects,
  ]);
  const result = openDocument(buildClassicPdf(all, '/Root 1 0 R')).renderPage(0, SIDE);
  expect(result.problems).toEqual([]);
  const offset = (y * SIDE + x) * 4;
  return [...result.surface.pixels.subarray(offset, offset + 3)];
}

const PRINTED_BLACK = render({ content: '0 0 0 1 k 0 0 40 40 re f' });

test.each([
  { name: 'vacía', maskExtra: '' },
  { name: 'vacía con /BC negro', maskExtra: '/BC [0 0 0 1]' },
])('una máscara de luminosidad CMYK $name oculta todo', ({ maskExtra }) => {
  expect(render({ content: MASKED_BLACK, maskExtra })).toEqual(WHITE);
});

test.each([
  { name: 'un relleno K=1', mask: '0 0 0 1 k 0 0 40 40 re f' },
  { name: 'un relleno con sc', mask: '/DeviceCMYK cs 0 0 0 1 sc 0 0 40 40 re f' },
  { name: 'una imagen CMYK', mask: '40 0 0 40 0 0 cm /I Do' },
  {
    name: 'una imagen en línea',
    mask: '40 0 0 40 0 0 cm BI /W 1 /H 1 /CS /CMYK /BPC 8 /F /AHx ID 000000FF> EI',
  },
  { name: 'un formulario', mask: '/F Do' },
  { name: 'un mosaico', mask: '/Pattern cs /P scn 0 0 40 40 re f' },
])('dentro de una máscara de luminosidad CMYK el negro de $name oculta', ({ mask }) => {
  expect(render({ content: MASKED_BLACK, mask })).toEqual(WHITE);
});

test('un sombreado K=1 dentro de la máscara oculta', () => {
  const shading =
    '<< /ShadingType 2 /ColorSpace /DeviceCMYK /Coords [0 0 40 0] /Function << /FunctionType 2 /Domain [0 1] /N 1 /C0 [0 0 0 1] /C1 [0 0 0 1] >> >>';
  const scene = {
    content: MASKED_BLACK,
    mask: '/S0 sh',
    objects: [[5, form('/S0 sh', `<< /Shading << /S0 ${shading} >> >>`)]] as const,
  };

  expect(render(scene)).toEqual(WHITE);
});

test('medio negro dentro de la máscara deja pasar la mitad', () => {
  const color = render({ content: MASKED_BLACK, mask: '0 0 0 0.5 k 0 0 40 40 re f' });

  for (const channel of color) expect(Math.abs(channel - HALF_LEVEL)).toBeLessThanOrEqual(1);
});

test.each([
  { name: 'un formulario', paint: '/F Do' },
  { name: 'una imagen', paint: 'q 40 0 0 40 0 0 cm /I Do Q' },
  { name: 'un mosaico', paint: '/Pattern cs /P scn 0 0 40 40 re f' },
])('el negro de $name, dentro y fuera de la máscara, es el de cada sitio', ({ paint }) => {
  const scene = {
    content: `q 0 0 20 40 re W n ${paint} Q q 20 0 20 40 re W n ${MASKED_BLACK} Q`,
    mask: paint,
  };
  const reversed = {
    content: `q 20 0 20 40 re W n ${MASKED_BLACK} Q q 0 0 20 40 re W n ${paint} Q`,
    mask: paint,
  };

  for (const either of [scene, reversed]) {
    expect(render(either, 10)).toEqual(PRINTED_BLACK);
    expect(render(either, 30)).toEqual(WHITE);
  }
});

test.each([
  { name: 'K=1', backdrop: '0 0 0 1', expected: 255 },
  { name: 'K=0,5', backdrop: '0 0 0 0.5', expected: HALF_LEVEL },
])('el /BC $name de un grupo ICCBased CMYK usa la fórmula directa', ({ backdrop, expected }) => {
  const color = render({
    content: MASKED_BLACK,
    maskExtra: `/BC [${backdrop}]`,
    objects: [
      [
        5,
        {
          dictionary:
            '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS [/ICCBased 9 0 R] >>',
          data: new Uint8Array(0),
        },
      ],
      [9, { dictionary: '/N 4 /Alternate /DeviceCMYK', data: new Uint8Array(0) }],
    ],
  });

  for (const channel of color) expect(Math.abs(channel - expected)).toBeLessThanOrEqual(1);
});
