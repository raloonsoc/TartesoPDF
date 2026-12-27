import { describe, expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { buildProgressiveJpeg } from './jpeg-progressive-builder.ts';
import { buildFlatJpx } from './jpx-flat.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const LONG_SIDE = 2000;
const TOLERANCE = 3;
const TIMEOUT_MILLISECONDS = 30_000;
const encoder = new TextEncoder();

type Scene = {
  readonly image: string;
  readonly data: Uint8Array;
  readonly content?: string;
  readonly resources?: string;
  readonly objects?: readonly (readonly [number, PdfFixture])[];
};

function render({ image, data, content, resources, objects }: Scene, longSide = LONG_SIDE) {
  const pdf = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 600 800] /Resources ${resources ?? '<< /XObject << /Im 4 0 R >> >>'} /Contents 5 0 R >>`,
    ],
    [4, { dictionary: `/Type /XObject /Subtype /Image ${image}`, data }],
    [5, { dictionary: '', data: encoder.encode(content ?? '600 0 0 800 0 0 cm /Im Do') }],
    ...(objects ?? []),
  ]);
  const document = openDocument(buildClassicPdf(pdf, '/Root 1 0 R'));
  const { surface, problems } = document.renderPage(0, longSide);
  const colorAt = (x: number, y: number) => {
    const index =
      (Math.floor(y * surface.height) * surface.width + Math.floor(x * surface.width)) * 4;
    return [...surface.pixels.subarray(index, index + 3)];
  };
  return { colorAt, problems };
}

function expectColor(actual: readonly number[], expected: readonly number[]): void {
  for (const [channel, value] of expected.entries()) {
    expect(Math.abs((actual[channel] ?? -1) - value)).toBeLessThanOrEqual(TOLERANCE);
  }
}

function flatBlock(sample: number): Int32Array {
  const block = new Int32Array(64);
  block[0] = (sample - 128) * 8;
  return block;
}

function halves(width: number, height: number, top: number[], bottom: number[]) {
  const boundary = Math.floor(height / 16);
  return buildProgressiveJpeg({
    width,
    height,
    planes: top.map((sample, component) => {
      const upper = flatBlock(sample);
      const lower = flatBlock(bottom[component] ?? 0);
      upper[1] = 2;
      lower[8] = -3;
      return { h: 1, v: 1, block: (_x, y) => (y < boundary ? upper : lower) };
    }),
    scans: [
      { components: top.map((_, index) => index), start: 0, end: 0, high: 0, low: 0 },
      ...top.map((_, index) => ({ components: [index], start: 1, end: 63, high: 0, low: 1 })),
      ...top.map((_, index) => ({ components: [index], start: 1, end: 63, high: 1, low: 0 })),
    ],
  });
}

const DCT = '/BitsPerComponent 8 /Filter /DCTDecode';

describe('imágenes grandes dibujadas a escala', () => {
  test(
    'un JPEG progresivo de 4961 × 7016 en 4:4:4 no sale en blanco ni supera el tope de memoria',
    () => {
      const data = halves(4961, 7016, [100, 128, 200], [200, 90, 128]);

      const { colorAt, problems } = render({
        image: `/Width 4961 /Height 7016 /ColorSpace /DeviceRGB ${DCT}`,
        data,
      });

      expect(problems).toEqual([]);
      expectColor(colorAt(0.5, 0.25), [201, 49, 100]);
      expectColor(colorAt(0.5, 0.75), [200, 213, 133]);
    },
    TIMEOUT_MILLISECONDS,
  );

  test(
    'un JPX de 12608 × 16806 no sale en blanco ni supera el tope de memoria',
    () => {
      const data = buildFlatJpx({ width: 12_608, height: 16_806, components: 3, levels: 5 });

      const { colorAt, problems } = render({
        image:
          '/Width 12608 /Height 16806 /ColorSpace /DeviceRGB /Decode [0 1 0 0 1 1] /Filter /JPXDecode',
        data,
      });

      expect(problems).toEqual([]);
      expectColor(colorAt(0.5, 0.5), [128, 0, 255]);
    },
    TIMEOUT_MILLISECONDS,
  );

  test.each([
    ['girada', '0 800 -600 0 600 0 cm'],
    ['inclinada', '500 0 100 800 0 0 cm'],
  ])('dibuja una imagen grande %s', (_name, matrix) => {
    const { colorAt, problems } = render(
      {
        image: `/Width 4096 /Height 4096 /ColorSpace /DeviceGray ${DCT}`,
        data: halves(4096, 4096, [60], [60]),
        content: `${matrix} /Im Do`,
      },
      400,
    );

    expect(problems).toEqual([]);
    expectColor(colorAt(0.5, 0.5), [60, 60, 60]);
  });

  test.each([
    ['dentro de un grupo de transparencia', 'form'],
    ['dentro de un patrón de mosaico', 'pattern'],
  ])('dibuja una imagen grande %s', (_name, kind) => {
    const images = '<< /XObject << /Im 4 0 R >> >>';
    const stream = encoder.encode('600 0 0 800 0 0 cm /Im Do');
    const scene: Pick<Scene, 'content' | 'resources' | 'objects'> =
      kind === 'form'
        ? {
            resources: '<< /XObject << /Fm 6 0 R >> >>',
            content: '/Fm Do',
            objects: [
              [
                6,
                {
                  dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 600 800] /Group << /S /Transparency >> /Resources ${images}`,
                  data: stream,
                },
              ],
            ],
          }
        : {
            resources: '<< /Pattern << /P 6 0 R >> >>',
            content: '/Pattern cs /P scn 0 0 600 800 re f',
            objects: [
              [
                6,
                {
                  dictionary: `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 600 800] /XStep 600 /YStep 800 /Resources ${images}`,
                  data: stream,
                },
              ],
            ],
          };

    const { colorAt, problems } = render(
      {
        image: `/Width 4096 /Height 2048 /ColorSpace /DeviceGray ${DCT}`,
        data: halves(4096, 2048, [60], [60]),
        ...scene,
      },
      400,
    );

    expect(problems).toEqual([]);
    expectColor(colorAt(0.5, 0.5), [60, 60, 60]);
  });

  test('dibuja el canal alfa de un JPX reducido', () => {
    const data = buildFlatJpx({ width: 4096, height: 2048, components: 2, levels: 4 });

    const { colorAt, problems } = render(
      {
        image: '/Width 4096 /Height 2048 /ColorSpace /DeviceGray /SMaskInData 1 /Filter /JPXDecode',
        data,
      },
      400,
    );

    expect(problems).toEqual([]);
    expectColor(colorAt(0.5, 0.5), [191, 191, 191]);
  });

  test('avisa de un JPX truncado y dibuja lo que hay', () => {
    const data = buildFlatJpx({ width: 4096, height: 2048, components: 1, levels: 4 });

    const { colorAt, problems } = render(
      {
        image: '/Width 4096 /Height 2048 /ColorSpace /DeviceGray /Filter /JPXDecode',
        data: data.subarray(0, data.length - 6),
      },
      400,
    );

    expect(problems.join()).toContain('JPX');
    expectColor(colorAt(0.5, 0.5), [128, 128, 128]);
  });
});
