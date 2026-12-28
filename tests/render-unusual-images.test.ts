import { expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { buildFlatJpeg } from './jpeg-flat.ts';
import { buildFlatJpx } from './jpx-flat.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const SIDE = 40;
const DRAW_IMAGE = 'q 40 0 0 40 0 0 cm /Im Do Q';
const SOS_MARKER = 0xda;

type Scene = {
  readonly content?: string;
  readonly resources?: string;
  readonly objects: readonly (readonly [number, PdfFixture])[];
};

function render(scene: Scene) {
  const { content = DRAW_IMAGE, resources = '/XObject << /Im 5 0 R >>' } = scene;
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /MediaBox [0 0 40 40] /Contents 4 0 R /Resources << ${resources} >> >>`],
    [4, { dictionary: '', data: encoder.encode(content) }],
    ...scene.objects,
  ]);
  const result = openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, SIDE);
  const at = (x: number, y: number) => {
    const offset = (y * SIDE + x) * 4;
    return [...result.surface.pixels.subarray(offset, offset + 3)];
  };
  return { problems: result.problems, at };
}

function image(entries: string, data: Uint8Array): PdfFixture {
  return { dictionary: `/Type /XObject /Subtype /Image ${entries}`, data };
}

function sequentialJpegWithSpectralEnd(sample: number, spectralEnd: number): Uint8Array {
  const data = buildFlatJpeg([sample]);
  const marker = data.findIndex((byte, index) => byte === 0xff && data[index + 1] === SOS_MARKER);
  data[marker + 8] = spectralEnd;
  return data;
}

test('un JPEG secuencial que declara mal su banda espectral se dibuja entero', () => {
  const page = render({
    objects: [
      [
        5,
        image(
          '/Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
          sequentialJpegWithSpectralEnd(64, 0),
        ),
      ],
    ],
  });
  expect(page.problems).toEqual([]);
  expect(page.at(20, 20)).toEqual([64, 64, 64]);
});

const RED_PAIR = Uint8Array.of(255, 0, 0, 255, 0, 0);
const OVER_BLUE = '0 0 1 rg 0 0 40 40 re f q 40 0 0 40 0 0 cm /Im Do Q';

function redImageWithMask(maskEntries: string, maskData: Uint8Array, resources?: string) {
  return render({
    content: OVER_BLUE,
    resources: `/XObject << /Im 5 0 R >>${resources ?? ''}`,
    objects: [
      [
        5,
        image(
          '/Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask 6 0 R',
          RED_PAIR,
        ),
      ],
      [6, image(`/Width 2 /Height 1 ${maskEntries}`, maskData)],
    ],
  });
}

test.each([
  { name: 'sin /Decode', data: Uint8Array.of(0x40), decode: '', opaque: 30, clear: 10 },
  {
    name: 'con /Decode [1 0]',
    data: Uint8Array.of(0x40),
    decode: '/Decode [1 0]',
    opaque: 10,
    clear: 30,
  },
])('una /Mask gris de un bit sin /ImageMask $name da la opacidad de la imagen', (mask) => {
  const page = redImageWithMask(
    `/ColorSpace /DeviceGray /BitsPerComponent 1 ${mask.decode}`,
    mask.data,
  );
  expect(page.problems).toEqual([]);
  expect(page.at(mask.opaque, 20)).toEqual([255, 0, 0]);
  expect(page.at(mask.clear, 20)).toEqual([0, 0, 255]);
});

test.each([
  { name: 'de color', entries: '/ColorSpace /DeviceRGB /BitsPerComponent 8' },
  { name: 'sin /ColorSpace ni /ImageMask', entries: '/BitsPerComponent 1' },
])('una /Mask $name cuesta solo su imagen', ({ entries }) => {
  const page = redImageWithMask(entries, Uint8Array.of(0, 0, 0, 0, 0, 0));
  expect(page.problems).toHaveLength(1);
  expect(page.at(20, 20)).toEqual([0, 0, 255]);
});

test.each([
  { name: 'con menos componentes', backdrop: '[0]' },
  { name: 'con más componentes', backdrop: '[1 1 1 1]' },
])('una máscara de luminosidad con /BC $name se aplica sobre negro', ({ backdrop }) => {
  const page = render({
    content: '/G gs 1 0 0 rg 0 0 40 40 re f',
    resources: `/ExtGState << /G << /SMask << /S /Luminosity /G 5 0 R /BC ${backdrop} >> >> >>`,
    objects: [
      [
        5,
        {
          dictionary:
            '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceRGB >> /Resources << >>',
          data: encoder.encode('1 g 0 0 20 40 re f'),
        },
      ],
    ],
  });
  expect(page.problems).toHaveLength(1);
  expect(page.at(10, 20)).toEqual([255, 0, 0]);
  expect(page.at(30, 20)).toEqual([255, 255, 255]);
});

const FLAT_GRAY_JPX = { width: 2, height: 1, levels: 0 };

test.each([
  {
    name: 'con un espacio con nombre en los recursos',
    entries: '/ColorSpace /Alias /BitsPerComponent 8',
    data: Uint8Array.of(128, 128),
    resources: ' /ColorSpace << /Alias /DeviceGray >>',
  },
  {
    name: 'en JPEG',
    entries: '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
    data: buildFlatJpeg([128]),
    size: '/Width 8 /Height 8',
  },
  {
    name: 'en JPX',
    entries: '/ColorSpace /DeviceGray /Filter /JPXDecode',
    data: buildFlatJpx({ ...FLAT_GRAY_JPX, components: 1 }),
  },
  {
    name: 'en JPX de un componente sin /ColorSpace',
    entries: '/Filter /JPXDecode',
    data: buildFlatJpx({ ...FLAT_GRAY_JPX, components: 1 }),
  },
])('una /Mask gris $name da la opacidad', ({ entries, data, resources, size }) => {
  const page = render({
    content: OVER_BLUE,
    resources: `/XObject << /Im 5 0 R >>${resources ?? ''}`,
    objects: [
      [
        5,
        image(
          '/Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask 6 0 R',
          RED_PAIR,
        ),
      ],
      [6, image(`${size ?? '/Width 2 /Height 1'} ${entries}`, data)],
    ],
  });
  expect(page.problems).toEqual([]);
  expect(page.at(20, 20)).toEqual([128, 0, 127]);
});

test.each([
  {
    name: 'en JPX de tres componentes sin /ColorSpace',
    entries: '/Filter /JPXDecode',
    data: buildFlatJpx({ ...FLAT_GRAY_JPX, components: 3 }),
  },
  {
    name: 'con un espacio de color que se define con él mismo',
    entries: '/ColorSpace /Alias /BitsPerComponent 8',
    data: Uint8Array.of(128, 128),
    resources: ' /ColorSpace << /Alias /Alias >>',
  },
])('una /Mask $name cuesta solo su imagen', ({ entries, data, resources }) => {
  const page = redImageWithMask(entries, data, resources);
  expect(page.problems).toHaveLength(1);
  expect(page.at(20, 20)).toEqual([0, 0, 255]);
});

test.each([
  { name: 'su imagen de color', space: '/DeviceRGB', mask: '5 0 R' },
  { name: 'su imagen gris', space: '/DeviceGray', mask: '5 0 R' },
  { name: 'una máscara que se apunta a sí misma', space: '/DeviceRGB', mask: '6 0 R' },
])('una /Mask que apunta a $name cuesta solo su imagen', ({ space, mask }) => {
  const page = render({
    content: OVER_BLUE,
    objects: [
      [
        5,
        image(
          `/Width 2 /Height 1 /ColorSpace ${space} /BitsPerComponent 8 /Mask ${mask}`,
          RED_PAIR,
        ),
      ],
      [
        6,
        image(
          '/Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Mask 6 0 R',
          RED_PAIR,
        ),
      ],
    ],
  });
  expect(page.problems).toHaveLength(1);
  expect(page.at(20, 20)).toEqual([0, 0, 255]);
});

function deviceNFill(domain: string) {
  return render({
    content: '0 0 1 rg 20 0 20 40 re f /CS0 cs 1 1 scn 0 0 20 40 re f',
    resources: '/ColorSpace << /CS0 [/DeviceN [/Spot /None] /DeviceRGB 5 0 R] >>',
    objects: [
      [
        5,
        {
          dictionary: `/FunctionType 0 /Domain [${domain}] /Range [0 1 0 1 0 1] /Size [2 2] /BitsPerSample 8`,
          data: Uint8Array.of(255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 255, 0),
        },
      ],
    ],
  });
}

test('un /DeviceN cuya función tiene un intervalo de /Domain sin longitud se pinta', () => {
  const page = deviceNFill('0 1 0 0');
  expect(page.problems).toEqual([]);
  expect(page.at(10, 20)).toEqual([255, 0, 0]);
});

test('un intervalo de /Domain invertido cuesta solo lo que usa esa función', () => {
  const page = deviceNFill('0 1 1 0');
  expect(page.problems.length).toBeGreaterThan(0);
  expect(page.at(30, 20)).toEqual([0, 0, 255]);
});
