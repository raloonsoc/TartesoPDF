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

describe('fidelidad de las imágenes reducidas', () => {
  const GRAY_DCT = `/ColorSpace /DeviceGray ${DCT}`;

  test(
    'no desplaza las columnas de una imagen cuyo tamaño no es múltiplo de la escala',
    () => {
      const [width, height, side] = [8193, 8200, 1024];
      const sampleAt = (column: number) => (Math.floor(column / 16) % 2 === 0 ? 16 : 239);
      const dark = flatBlock(16);
      const light = flatBlock(239);
      const data = buildProgressiveJpeg({
        width,
        height,
        planes: [{ h: 1, v: 1, block: (x) => (Math.floor(x / 2) % 2 === 0 ? dark : light) }],
        scans: [{ components: [0], start: 0, end: 0, high: 0, low: 0 }],
      });

      const { colorAt, problems } = render(
        {
          image: `/Width ${width} /Height ${height} ${GRAY_DCT}`,
          data,
          content: '600 0 0 800 0 0 cm /Im Do',
        },
        side,
      );

      expect(problems).toEqual([]);
      const columns = Math.floor((side * 600) / 800);
      for (let x = 0; x < columns; x++) {
        const from = (x * width) / columns;
        const to = ((x + 1) * width) / columns;
        let sum = 0;
        for (let at = Math.floor(from); at < to; at++) {
          sum += (Math.min(at + 1, to) - Math.max(at, from)) * sampleAt(at);
        }
        const actual = colorAt((x + 0.5) / columns, 0.5)[0] ?? -1;
        expect(Math.abs(actual - sum / (to - from))).toBeLessThanOrEqual(TOLERANCE);
      }
    },
    TIMEOUT_MILLISECONDS,
  );
});

describe('máscaras de imagen con una máscara suave reducida', () => {
  test(
    'coloca la /SMask reducida sobre toda la máscara de imagen',
    () => {
      const { colorAt, problems } = render({
        image: '/Width 8 /Height 8 /ImageMask true /SMask 6 0 R',
        data: new Uint8Array(8),
        content: '1 0 0 rg 600 0 0 800 0 0 cm /Im Do',
        objects: [
          [
            6,
            {
              dictionary: `/Subtype /Image /Width 8193 /Height 8201 /ColorSpace /DeviceGray ${DCT}`,
              data: halves(8193, 8201, [255], [0]),
            },
          ],
        ],
      });

      expect(problems).toEqual([]);
      for (const x of [0.01, 0.99]) {
        expectColor(colorAt(x, 0.49), [255, 0, 0]);
        expectColor(colorAt(x, 0.51), [255, 255, 255]);
      }
    },
    TIMEOUT_MILLISECONDS,
  );
});

describe('imágenes que caben enteras', () => {
  const size = { width: 4096, height: 2048 };
  const stripes = new Int32Array(64);
  stripes[4] = 1016;
  const data = buildProgressiveJpeg({
    ...size,
    planes: [{ h: 1, v: 1, block: () => stripes }],
    scans: [
      { components: [0], start: 0, end: 0, high: 0, low: 0 },
      { components: [0], start: 1, end: 63, high: 0, low: 0 },
    ],
  });
  const image = `/Width ${size.width} /Height ${size.height} /ColorSpace /DeviceGray ${DCT}`;
  const masked: Scene = {
    image: `${image} /SMask 6 0 R`,
    data,
    objects: [[6, { dictionary: `/Type /XObject /Subtype /Image ${image}`, data }]],
  };
  const small = 'q 75 0 0 50 0 0 cm /Im Do Q';
  const large = 'q 4096 0 0 2048 0 400 cm /Im Do Q';
  const sample = (content: string) =>
    render({ ...masked, content }, 800).colorAt(0.06, 0.97)[0] ?? -1;

  test(
    'mantienen la correlación entre el color y la máscara al dibujarse pequeñas',
    () => {
      expect(sample(small)).toBeGreaterThanOrEqual(255 - TOLERANCE);
    },
    TIMEOUT_MILLISECONDS,
  );

  test(
    'se dibujan igual sea cual sea el tamaño al que se dibujaron antes',
    () => {
      expect(sample(`${large} ${large} ${small}`)).toBe(sample(small));
    },
    TIMEOUT_MILLISECONDS,
  );
});

describe('imágenes muy reducidas dibujadas giradas', () => {
  const SIDE = 2048;
  const CHECKER = 2;
  const PALETTE = '[/Indexed /DeviceRGB 2 <000000 FF0000 FFFFFF>]';

  function checker(index: number): Uint8Array {
    const data = new Uint8Array(SIDE * SIDE);
    for (let y = 0; y < SIDE; y++) {
      for (let x = 0; x < SIDE; x++) {
        const odd = (Math.floor(x / CHECKER) + Math.floor(y / CHECKER)) % 2 === 1;
        data[y * SIDE + x] = odd ? index : 0;
      }
    }
    return data;
  }

  test.each([
    ['promedia los colores de la paleta y nunca los índices', 2, ''],
    ['no tiñe con los píxeles que quita la máscara por color', 1, '/Mask [1 1]'],
  ])('%s', (_name, index, mask) => {
    const { colorAt, problems } = render(
      {
        image: `/Width ${SIDE} /Height ${SIDE} /ColorSpace ${PALETTE} /BitsPerComponent 8 ${mask}`,
        data: checker(index),
        content: '400 300 -300 400 300 0 cm /Im Do',
      },
      160,
    );

    expect(problems).toEqual([]);
    expectColor(colorAt(0.5, 0.5), [128, 128, 128]);
  });
});
