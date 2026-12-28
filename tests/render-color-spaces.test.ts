import { expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const D65 = '/WhitePoint [0.9505 1 1.089]';
const WHITE = [255, 255, 255];
const CMYK_RED = renderPixel('0 1 1 0 k 0 0 40 40 re f', '<< >>').color;

function renderPixel(
  content: string,
  resources: string,
  extraObjects: readonly (readonly [number, PdfFixture])[] = [],
) {
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /MediaBox [0 0 40 40] /Resources ${resources} /Contents 4 0 R >>`],
    [4, { dictionary: '', data: encoder.encode(content) }],
  ]);
  for (const [number, object] of extraObjects) objects.set(number, object);
  const result = openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, 40);
  const offset = (20 * 40 + 20) * 4;
  return {
    color: [...result.surface.pixels.subarray(offset, offset + 3)],
    problems: result.problems,
  };
}

function axial(space: string, color: string): string {
  return `<< /Shading << /S << /ShadingType 2 /ColorSpace ${space} /Coords [0 0 40 0] /Function << /FunctionType 2 /Domain [0 1] /N 1 /C0 [${color}] /C1 [${color}] >> >> >> >>`;
}

const spot = '<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [0 0 0 0] /C1 [0 1 1 0] >>';

test.each([
  { name: 'Lab', space: `[/Lab << ${D65} >>]`, color: '50 40 30', expected: [191, 88, 70] },
  {
    name: 'Separation',
    space: `[/Separation /R /DeviceCMYK ${spot}]`,
    color: '1',
    expected: CMYK_RED,
  },
  { name: 'DeviceN', space: `[/DeviceN [/R] /DeviceCMYK ${spot}]`, color: '1', expected: CMYK_RED },
  { name: 'None', space: `[/Separation /None /DeviceCMYK ${spot}]`, color: '1', expected: WHITE },
])('un sombreado en $name da el color calculado', ({ space, color, expected }) => {
  const result = renderPixel('/S sh', axial(space, color));

  expect(result.problems).toEqual([]);
  expect(result.color).toEqual([...expected]);
});

test('un sombreado no admite Indexed con función', () => {
  const result = renderPixel('/S sh', axial('[/Indexed /DeviceRGB 0 <FF0000>]', '0'));

  expect(result.problems).toHaveLength(1);
  expect(result.color).toEqual(WHITE);
});

test('un patrón sin color sobre /None no pinta', () => {
  const result = renderPixel(
    '/C cs 1 /P scn 0 0 40 40 re f',
    `<< /ColorSpace << /C [/Pattern [/Separation /None /DeviceCMYK ${spot}]] >> /Pattern << /P 10 0 R >> >>`,
    [
      [
        10,
        {
          dictionary:
            '/PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 40 40] /XStep 40 /YStep 40',
          data: encoder.encode('0 0 40 40 re f'),
        },
      ],
    ],
  );

  expect(result.problems).toEqual([]);
  expect(result.color).toEqual(WHITE);
});
