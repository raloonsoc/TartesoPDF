import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { createPageImageState, loadPageImage } from '../src/content/image-cache.ts';
import { createImageXObjectSource } from '../src/content/image-xobject.ts';
import { MAX_JPX_RETAINED_BYTES } from '../src/images/image-limits.ts';
import { createJpxBudget } from '../src/images/jpx-budget.ts';
import { buildContentPage } from './content-fixtures.ts';
import { buildProgressiveJpeg } from './jpeg-progressive-builder.ts';
import { buildFlatJpx } from './jpx-flat.ts';
import type { PdfFixture } from './pdf-builder.ts';

const WIDTH = 8192;
const HEIGHT = 8200;
const SIDE = 512;
const SMALL_BUDGET = 3_000_000;
const TIMEOUT_MILLISECONDS = 30_000;
const GRAY = new Int32Array(64);

function progressive(width: number, height: number): Uint8Array {
  return buildProgressiveJpeg({
    width,
    height,
    planes: [{ h: 1, v: 1, block: () => GRAY }],
    scans: [{ components: [0], start: 0, end: 0, high: 0, low: 0 }],
  });
}

const huge = progressive(WIDTH, HEIGHT);
const fitting = progressive(SIDE, SIDE);
const jpx = buildFlatJpx({ width: SIDE, height: SIDE, components: 1, levels: 4 });

function image(width: number, height: number, rest: string): string {
  return `/Subtype /Image /Width ${width} /Height ${height} ${rest}`;
}

const DCT = '/BitsPerComponent 8 /Filter /DCTDecode';
const FLATE = '/BitsPerComponent 8 /Filter /FlateDecode';
const JPX = '/Filter /JPXDecode';

function reference(number: number) {
  return { kind: 'reference' as const, objectNumber: number, generation: 0 };
}

function open(objects: readonly (readonly [number, PdfFixture])[]) {
  const { document } = buildContentPage({ contents: '', extraObjects: objects });
  const xobjects = { kind: 'dictionary' as const, entries: new Map([['Im', reference(4)]]) };
  const resources = { kind: 'dictionary' as const, entries: new Map([['XObject', xobjects]]) };
  return { document, resources };
}

function load(dictionary: string, data: Uint8Array, extra: [number, PdfFixture][] = []) {
  const { document, resources } = open([[4, { dictionary, data }], ...extra]);
  return loadPageImage(document, resources, 'Im', createPageImageState());
}

function loadWithin(
  capacity: number,
  dictionary: string,
  data: Uint8Array,
  extra: [number, PdfFixture][] = [],
) {
  const { document, resources } = open([[4, { dictionary, data }], ...extra]);
  const stream = document.resolve(reference(4));
  if (stream === null || typeof stream !== 'object' || stream.kind !== 'stream') {
    throw new Error('falta la imagen');
  }
  const budget = createJpxBudget();
  budget.retained = capacity;
  return createImageXObjectSource(document, stream, resources, 'Im', budget);
}

function softMask(width: number, height: number, rest: string, data: Uint8Array) {
  const dictionary = image(width, height, `${rest} /ColorSpace /DeviceGray`);
  const entry: [number, PdfFixture] = [5, { dictionary, data }];
  return entry;
}

describe('reducción de las imágenes que no caben', () => {
  test.each([
    ['en gris', `${DCT} /ColorSpace /DeviceGray`],
    ['con /Decode', `${DCT} /ColorSpace /DeviceGray /Decode [1 0]`],
    ['en CalGray', `${DCT} /ColorSpace [/CalGray << /WhitePoint [1 1 1] >>]`],
  ])(
    'reduce a la mitad un JPEG progresivo %s que no cabe',
    (_name, rest) => {
      const source = load(image(WIDTH, HEIGHT, rest), huge);

      expect([source.width, source.height]).toEqual([WIDTH / 2, HEIGHT / 2]);
      expect(source.extent).toEqual({ left: 0, top: 0, width: WIDTH / 2, height: HEIGHT / 2 });
    },
    TIMEOUT_MILLISECONDS,
  );

  test.each([
    ['máscara por color', `${DCT} /ColorSpace /DeviceGray /Mask [0 10]`],
    ['espacio Indexed', `${DCT} /ColorSpace [/Indexed /DeviceGray 1 <00ff>]`],
  ])(
    'no reduce la imagen con %s',
    (_name, rest) => {
      const source = load(image(WIDTH, HEIGHT, rest), huge);

      expect(() => source.rows().next()).toThrow('límite de coeficientes');
    },
    TIMEOUT_MILLISECONDS,
  );

  test('reduce un JPX al menor nivel que cabe en su presupuesto', () => {
    const dictionary = image(SIDE, SIDE, `${JPX} /ColorSpace /DeviceGray`);

    const whole = loadWithin(MAX_JPX_RETAINED_BYTES, dictionary, jpx);
    const reduced = loadWithin(SMALL_BUDGET / 4, dictionary, jpx);

    expect([whole.width, whole.extent]).toEqual([SIDE, undefined]);
    expect(reduced.width).toBeLessThan(SIDE);
    expect(reduced.width).toBeGreaterThan(SIDE / 8);
    expect(reduced.extent?.width).toBeCloseTo(SIDE / Math.round(SIDE / reduced.width), 0);
  });

  test('no reduce un JPX con espacio Indexed', () => {
    const dictionary = image(SIDE, SIDE, `${JPX} /ColorSpace [/Indexed /DeviceGray 1 <00ff>]`);

    expect(() => loadWithin(SMALL_BUDGET / 4, dictionary, jpx)).toThrow('presupuesto');
  });

  test.each([
    ['con /Matte', '/Matte [0]'],
    ['suave', ''],
  ])(
    'reduce a la vez la imagen y una máscara %s del mismo tamaño que no caben',
    (_name, matte) => {
      const mask = softMask(WIDTH, HEIGHT, `${DCT} ${matte}`, huge);

      const source = load(
        image(WIDTH, HEIGHT, `${DCT} /ColorSpace /DeviceGray /SMask 5 0 R`),
        huge,
        [mask],
      );

      expect([source.width, source.height, source.coverage]).toEqual([
        WIDTH / 2,
        HEIGHT / 2,
        undefined,
      ]);
    },
    TIMEOUT_MILLISECONDS,
  );

  test(
    'promedia sobre la rejilla de la imagen reducida una máscara del mismo tamaño que cabe',
    () => {
      const data = deflateSync(new Uint8Array(WIDTH * HEIGHT).fill(200));
      const mask = softMask(WIDTH, HEIGHT, FLATE, data);

      const source = load(
        image(WIDTH, HEIGHT, `${DCT} /ColorSpace /DeviceGray /SMask 5 0 R`),
        huge,
        [mask],
      );
      const row = source.rows().next().value;

      expect([source.width, source.height, source.coverage]).toEqual([
        WIDTH / 2,
        HEIGHT / 2,
        undefined,
      ]);
      expect([row?.[0], row?.[3]]).toEqual([100, 200]);
    },
    TIMEOUT_MILLISECONDS,
  );

  test(
    'superpone a la imagen reducida una máscara de otro tamaño',
    () => {
      const mask = softMask(SIDE, SIDE, DCT, fitting);

      const source = load(
        image(WIDTH, HEIGHT, `${DCT} /ColorSpace /DeviceGray /SMask 5 0 R`),
        huge,
        [mask],
      );

      expect([source.width, source.coverage?.width]).toEqual([WIDTH / 2, SIDE]);
    },
    TIMEOUT_MILLISECONDS,
  );

  test('aplica /Matte con la máscara reducida a una imagen que cabe entera', () => {
    const data = deflateSync(new Uint8Array(SIDE * SIDE).fill(64));
    const mask = softMask(SIDE, SIDE, `${JPX} /Matte [0]`, jpx);

    const source = loadWithin(
      SMALL_BUDGET / 4,
      image(SIDE, SIDE, `${FLATE} /ColorSpace /DeviceGray /SMask 5 0 R`),
      data,
      [mask],
    );
    const row = source.rows().next().value;

    expect([source.width, source.height, source.coverage]).toEqual([SIDE, SIDE, undefined]);
    expect([...(row?.subarray(0, 4) ?? [])]).toEqual([64, 64, 64, 128]);
  });

  test('decodifica completo un JPX con /SMaskInData 2 que cabe entero', () => {
    const data = buildFlatJpx({ width: SIDE, height: SIDE, components: 2, levels: 4 });

    const source = load(image(SIDE, SIDE, `${JPX} /ColorSpace /DeviceGray /SMaskInData 2`), data);

    expect([source.width, source.extent]).toEqual([SIDE, undefined]);
  });
});
