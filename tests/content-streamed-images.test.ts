import { afterEach, describe, expect, test } from 'bun:test';
import type { DrawImage } from '../src/content/draw-target.ts';
import { createStreamedImage } from '../src/content/image-stream.ts';
import {
  createImageXObjectSource,
  findImageXObjectStream,
  readImageHeader,
} from '../src/content/image-xobject.ts';
import { CosDocument } from '../src/cos/document.ts';
import type { PdfDictionary } from '../src/cos/objects.ts';
import { compressed, imagePdf, pngFiltered, tiffFiltered } from './huge-image-fixtures.ts';
import { neverStartingThreads, restoreThreads } from './inflate-thread-fixtures.ts';

const WIDTH = 37;
const HEIGHT = 23;

type Source = (document: CosDocument, resources: PdfDictionary) => DrawImage | undefined;

function samples(rowBytes: number): Uint8Array {
  return Uint8Array.from(
    { length: rowBytes * HEIGHT },
    (_, index) => (index * 37 + (index >> 4)) % 251,
  );
}

function load(bytes: Uint8Array, source: Source): DrawImage {
  const document = CosDocument.open(bytes);
  const resources: PdfDictionary = {
    kind: 'dictionary',
    entries: new Map([
      [
        'XObject',
        {
          kind: 'dictionary',
          entries: new Map([['Im', { kind: 'reference', objectNumber: 4, generation: 0 }]]),
        },
      ],
    ]),
  };
  const image = source(document, resources);
  if (image === undefined) throw new Error('No hay imagen');
  return image;
}

const general: Source = (document, resources) =>
  createImageXObjectSource(
    document,
    findImageXObjectStream(document, resources, 'Im'),
    resources,
    'Im',
  );

const streamed: Source = (document, resources) => {
  const stream = findImageXObjectStream(document, resources, 'Im');
  const size = readImageHeader(document, stream, 'Im');
  return createStreamedImage(document, stream, resources, size, 0);
};

function allRows(image: DrawImage): number[] {
  const rows = image.rows();
  const output: number[] = [];
  for (let next = rows.next(); next.done !== true; next = rows.next()) output.push(...next.value);
  return output;
}

function expectSameRows(dictionary: string, data: Uint8Array): number[] {
  const bytes = imagePdf({ dictionary, data });
  const expected = load(bytes, general);
  const actual = load(bytes, streamed);
  expect(actual.format).toBe(expected.format);
  const rows = allRows(actual);
  expect(rows).toEqual(allRows(expected));
  return rows;
}

const SIZE = `/Width ${WIDTH} /Height ${HEIGHT}`;
const PREDICTED = `/Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /Columns ${WIDTH} >>`;

describe('imagen descomprimida por filas', () => {
  afterEach(restoreThreads);

  test('si su hilo nunca responde, no cambia ningún píxel', () => {
    neverStartingThreads();
    const data = samples(WIDTH * 3);

    const rows = expectSameRows(
      `${SIZE} /ColorSpace /DeviceRGB /BitsPerComponent 8 ${PREDICTED}`,
      compressed(pngFiltered(data, WIDTH * 3, 3)),
    );

    expect(rows).toEqual([...data]);
  });

  test('entrega el gris tal como se construyó', () => {
    const data = samples(WIDTH);

    const rows = expectSameRows(
      `${SIZE} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
      compressed(data),
    );

    expect(rows).toEqual([...data].flatMap((value) => [value, value, value]));
  });

  test('deshace los cinco predictores PNG', () => {
    const data = samples(WIDTH * 3);

    const rows = expectSameRows(
      `${SIZE} /ColorSpace /DeviceRGB /BitsPerComponent 8 ${PREDICTED}`,
      compressed(pngFiltered(data, WIDTH * 3, 3)),
    );

    expect(rows).toEqual([...data]);
  });

  test('deshace el predictor TIFF', () => {
    const data = samples(WIDTH * 3);

    const rows = expectSameRows(
      `${SIZE} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 2 /Colors 3 /Columns ${WIDTH} >>`,
      compressed(tiffFiltered(data, WIDTH * 3, 3)),
    );

    expect(rows).toEqual([...data]);
  });

  test('lee una imagen sin filtro', () => {
    const data = samples(WIDTH * 3);

    expect(expectSameRows(`${SIZE} /ColorSpace /DeviceRGB /BitsPerComponent 8`, data)).toEqual([
      ...data,
    ]);
  });

  test.each([
    ['CMYK de 8 bits', '/ColorSpace /DeviceCMYK /BitsPerComponent 8', WIDTH * 4],
    ['gris de 1 bit', '/ColorSpace /DeviceGray /BitsPerComponent 1', Math.ceil(WIDTH / 8)],
    ['RGB de 1 bit', '/ColorSpace /DeviceRGB /BitsPerComponent 1', Math.ceil((WIDTH * 3) / 8)],
    ['gris de 16 bits', '/ColorSpace /DeviceGray /BitsPerComponent 16', WIDTH * 2],
    [
      'CalGray de 16 bits',
      '/ColorSpace [/CalGray << /WhitePoint [0.9505 1 1.089] >>] /BitsPerComponent 16',
      WIDTH * 2,
    ],
    [
      'Lab de 16 bits',
      '/ColorSpace [/Lab << /WhitePoint [0.9505 1 1.089] >>] /BitsPerComponent 16',
      WIDTH * 6,
    ],
    ['gris invertido', '/ColorSpace /DeviceGray /BitsPerComponent 8 /Decode [1 0]', WIDTH],
    [
      'Indexed de 8 bits',
      '/ColorSpace [/Indexed /DeviceRGB 1 <FF000000FF00>] /BitsPerComponent 8',
      WIDTH,
    ],
    [
      'Indexed de 1 bit',
      '/ColorSpace [/Indexed /DeviceRGB 1 <FF000000FF00>] /BitsPerComponent 1',
      Math.ceil(WIDTH / 8),
    ],
    ['máscara de imagen', '/ImageMask true', Math.ceil(WIDTH / 8)],
    ['máscara de imagen invertida', '/ImageMask true /Decode [1 0]', Math.ceil(WIDTH / 8)],
  ])('coincide con el camino general en %s', (_name, dictionary, rowBytes) => {
    expectSameRows(`${SIZE} ${dictionary} /Filter /FlateDecode`, compressed(samples(rowBytes)));
  });

  test('deja de entregar filas donde termina un stream truncado', () => {
    const data = samples(WIDTH);
    const bytes = imagePdf({
      dictionary: `${SIZE} /ColorSpace /DeviceGray /BitsPerComponent 8`,
      data: data.subarray(0, WIDTH * 5 + 3),
    });

    expect(allRows(load(bytes, streamed))).toHaveLength(WIDTH * 5 * 3);
  });

  test('ignora los bytes que sobran', () => {
    const data = new Uint8Array(WIDTH * HEIGHT * 3).fill(9);
    const bytes = imagePdf({
      dictionary: `${SIZE} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
      data: compressed(data),
    });

    expect(allRows(load(bytes, streamed))).toHaveLength(WIDTH * HEIGHT * 3);
  });

  test.each([
    ['otro filtro', '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode'],
    [
      'un predictor de otra anchura',
      '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 5 >>',
    ],
    [
      'máscara por color',
      '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Mask [0 1]',
    ],
  ])('deja al camino general una imagen con %s', (_name, dictionary) => {
    const bytes = imagePdf({
      dictionary: `${SIZE} ${dictionary}`,
      data: compressed(samples(WIDTH)),
    });

    expect(() => load(bytes, streamed)).toThrow('No hay imagen');
  });
});
