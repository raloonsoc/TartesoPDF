import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { createPageImageState, loadPageImage } from '../src/content/image-cache.ts';
import type { ScaleRequest } from '../src/images/image-scale.ts';
import { buildContentPage } from './content-fixtures.ts';
import { buildProgressiveJpeg } from './jpeg-progressive-builder.ts';
import { buildFlatJpx } from './jpx-flat.ts';
import type { PdfFixture } from './pdf-builder.ts';

const WIDTH = 4096;
const HEIGHT = 2048;
const SMALL: ScaleRequest = { width: 512, height: 256 };
const MEDIUM: ScaleRequest = { width: 1024, height: 512 };
const GRAY = new Int32Array(64);

const jpeg = buildProgressiveJpeg({
  width: WIDTH,
  height: HEIGHT,
  planes: [{ h: 1, v: 1, block: () => GRAY }],
  scans: [{ components: [0], start: 0, end: 0, high: 0, low: 0 }],
});
const jpx = buildFlatJpx({ width: WIDTH, height: HEIGHT, components: 1, levels: 4 });

const BASE = `/Subtype /Image /Width ${WIDTH} /Height ${HEIGHT}`;
const DCT = `${BASE} /BitsPerComponent 8 /Filter /DCTDecode`;
const JPX = `${BASE} /Filter /JPXDecode`;

function reference(number: number) {
  return { kind: 'reference' as const, objectNumber: number, generation: 0 };
}

function open(objects: readonly (readonly [number, PdfFixture])[]) {
  const { document } = buildContentPage({ contents: '', extraObjects: objects });
  const xobjects = { kind: 'dictionary' as const, entries: new Map([['Im', reference(4)]]) };
  const resources = { kind: 'dictionary' as const, entries: new Map([['XObject', xobjects]]) };
  const state = createPageImageState();
  return (target: ScaleRequest | undefined) =>
    loadPageImage(document, resources, 'Im', state, target);
}

function sizeOf(dictionary: string, data: Uint8Array, extra: [number, PdfFixture][] = []) {
  const image = open([[4, { dictionary, data }], ...extra])(SMALL);
  return [image.width, image.height, image.coverage?.width];
}

describe('escala de las imágenes de la página', () => {
  test.each([
    ['en gris', `${DCT} /ColorSpace /DeviceGray`],
    ['con /Decode', `${DCT} /ColorSpace /DeviceGray /Decode [1 0]`],
    ['en CalGray', `${DCT} /ColorSpace [/CalGray << /WhitePoint [1 1 1] >>]`],
  ])('reduce un JPEG progresivo %s', (_name, dictionary) => {
    expect(sizeOf(dictionary, jpeg)).toEqual([512, 256, undefined]);
  });

  test('reduce un JPX', () => {
    expect(sizeOf(`${JPX} /ColorSpace /DeviceGray`, jpx)).toEqual([512, 256, undefined]);
  });

  test.each([
    ['máscara por color', `${DCT} /ColorSpace /DeviceGray /Mask [0 10]`, jpeg],
    ['espacio Indexed', `${DCT} /ColorSpace [/Indexed /DeviceGray 1 <00ff>]`, jpeg],
    ['espacio Indexed en JPX', `${JPX} /ColorSpace [/Indexed /DeviceGray 1 <00ff>]`, jpx],
    ['máscara por color en JPX', `${JPX} /ColorSpace /DeviceGray /Mask [0 10]`, jpx],
  ])('decodifica completa la imagen con %s', (_name, dictionary, data) => {
    expect(sizeOf(dictionary, data)).toEqual([WIDTH, HEIGHT, undefined]);
  });

  test('decodifica completas la imagen y su máscara con /Matte', () => {
    const mask: [number, PdfFixture] = [
      5,
      { dictionary: `${DCT} /ColorSpace /DeviceGray /Matte [0]`, data: jpeg },
    ];

    const size = sizeOf(`${DCT} /ColorSpace /DeviceGray /SMask 5 0 R`, jpeg, [mask]);

    expect(size).toEqual([WIDTH, HEIGHT, undefined]);
  });

  test('reduce a la vez la imagen y una máscara suave reducible', () => {
    const mask: [number, PdfFixture] = [
      5,
      { dictionary: `${DCT} /ColorSpace /DeviceGray`, data: jpeg },
    ];

    const size = sizeOf(`${DCT} /ColorSpace /DeviceGray /SMask 5 0 R`, jpeg, [mask]);

    expect(size).toEqual([512, 256, undefined]);
  });

  test('superpone a la imagen reducida una máscara que no admite escala', () => {
    const data = deflateSync(new Uint8Array(WIDTH * HEIGHT).fill(255));
    const mask: [number, PdfFixture] = [
      5,
      {
        dictionary: `${BASE} /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode`,
        data,
      },
    ];

    const size = sizeOf(`${DCT} /ColorSpace /DeviceGray /SMask 5 0 R`, jpeg, [mask]);

    expect(size).toEqual([512, 256, WIDTH]);
  });

  test('no separa una máscara reducible de una imagen que no admite escala', () => {
    const data = deflateSync(new Uint8Array(WIDTH * HEIGHT));
    const mask: [number, PdfFixture] = [
      5,
      { dictionary: `${DCT} /ColorSpace /DeviceGray`, data: jpeg },
    ];

    const size = sizeOf(
      `${BASE} /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode /SMask 5 0 R`,
      data,
      [mask],
    );

    expect(size).toEqual([WIDTH, HEIGHT, undefined]);
  });

  test('vuelve a decodificar la imagen cuando se dibuja más grande', () => {
    const load = open([[4, { dictionary: `${DCT} /ColorSpace /DeviceGray`, data: jpeg }]]);

    expect(load(SMALL).width).toBe(512);
    expect(load(MEDIUM).width).toBe(1024);
    expect(load(SMALL).width).toBe(1024);
    expect(load(undefined).width).toBe(WIDTH);
    expect(load(MEDIUM).width).toBe(WIDTH);
  });
});
