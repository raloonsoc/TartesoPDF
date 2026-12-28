import { expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const SIDE = 40;
const JUDGES_TOLERANCE = 24;
const SAMPLE_MAX = 255;

function renderPixel(
  content: string,
  resources = '<< >>',
  extraObjects: readonly (readonly [number, PdfFixture])[] = [],
): number[] {
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /MediaBox [0 0 40 40] /Resources ${resources} /Contents 4 0 R >>`],
    [4, { dictionary: '', data: encoder.encode(content) }],
  ]);
  for (const [number, object] of extraObjects) objects.set(number, object);
  const result = openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, SIDE);
  expect(result.problems).toEqual([]);
  const offset = (20 * SIDE + 20) * 4;
  return [...result.surface.pixels.subarray(offset, offset + 3)];
}

function paintFill(cmyk: readonly number[]): number[] {
  return renderPixel(`${cmyk.join(' ')} k 0 0 40 40 re f`);
}

function paintShading(cmyk: readonly number[]): number[] {
  const color = cmyk.join(' ');
  return renderPixel(
    '/S sh',
    `<< /Shading << /S << /ShadingType 2 /ColorSpace /DeviceCMYK /Coords [0 0 40 0] /Function << /FunctionType 2 /Domain [0 1] /N 1 /C0 [${color}] /C1 [${color}] >> >> >> >>`,
  );
}

function paintImage(cmyk: readonly number[], extra = ''): number[] {
  const samples = Uint8Array.from(cmyk, (value) => Math.round(value * SAMPLE_MAX));
  return renderPixel('40 0 0 40 0 0 cm /I Do', '<< /XObject << /I 5 0 R >> >>', [
    [
      5,
      {
        dictionary: `/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceCMYK /BitsPerComponent 8${extra}`,
        data: samples,
      },
    ],
    [
      6,
      {
        dictionary:
          '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
        data: Uint8Array.of(SAMPLE_MAX),
      },
    ],
  ]);
}

test.each([
  { name: 'cian', cmyk: [1, 0, 0, 0], judges: [0, 173, 239] },
  { name: 'magenta', cmyk: [0, 1, 0, 0], judges: [236, 1, 139] },
  { name: 'amarillo', cmyk: [0, 0, 1, 0], judges: [255, 241, 1] },
  { name: 'negro', cmyk: [0, 0, 0, 1], judges: [34, 31, 32] },
  { name: 'medio negro', cmyk: [0, 0, 0, 0.5], judges: [146, 146, 148] },
  { name: 'azul', cmyk: [1, 1, 0, 0], judges: [46, 48, 146] },
  { name: 'verde', cmyk: [1, 0, 1, 0], judges: [0, 165, 80] },
  { name: 'rojo', cmyk: [0, 1, 1, 0], judges: [237, 28, 36] },
  { name: 'magenta oscuro', cmyk: [0, 1, 0, 0.5], judges: [138, 0, 75] },
  { name: 'los tres sin negro', cmyk: [1, 1, 1, 0], judges: [54, 54, 57] },
])('el $name de DeviceCMYK se parece a la tinta impresa', ({ cmyk, judges }) => {
  const color = paintFill(cmyk);

  for (const [channel, expected] of judges.entries()) {
    expect(Math.abs((color[channel] ?? 0) - expected)).toBeLessThanOrEqual(JUDGES_TOLERANCE);
  }
});

test.each([
  { name: 'papel', cmyk: [0, 0, 0, 0], expected: [255, 255, 255] },
  { name: 'tinta máxima', cmyk: [1, 1, 1, 1], expected: [0, 0, 0] },
])('la $name de DeviceCMYK es exacta', ({ cmyk, expected }) => {
  expect(paintFill(cmyk)).toEqual([...expected]);
  expect(paintImage(cmyk)).toEqual([...expected]);
});

test.each([{ cmyk: [0.2, 0.4, 0.6, 0.2] }, { cmyk: [1, 0.2, 0, 0.4] }, { cmyk: [0, 0, 0, 1] }])(
  'el color $cmyk sale igual en un relleno, un degradado y una imagen',
  ({ cmyk }) => {
    const rounded = cmyk.map((value) => Math.round(value * SAMPLE_MAX) / SAMPLE_MAX);
    const fill = paintFill(rounded);

    expect(paintShading(rounded)).toEqual(fill);
    expect(paintImage(rounded)).toEqual(fill);
    expect(paintImage(rounded, ' /SMask 6 0 R')).toEqual(fill);
    expect(paintImage(rounded, ' /Decode [0 1 0 1 0 1 0 1]')).toEqual(fill);
  },
);
