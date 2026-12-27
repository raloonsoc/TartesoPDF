import { expect, test } from 'bun:test';
import { ImageError } from '../src/images/image-error.ts';
import { unpackSamples } from '../src/images/samples.ts';

const IDENTITY = [0, 1];

function allRows(image: { rows(): Iterator<Uint8Array> }): number[][] {
  const iterator = image.rows();
  const result: number[][] = [];
  for (let next = iterator.next(); !next.done; next = iterator.next()) {
    result.push([...next.value]);
  }
  return result;
}

test('desempaqueta gris de 1 bit respetando el relleno de cada fila', () => {
  const image = unpackSamples(Uint8Array.of(0b10100000, 0b01011111, 0b11111111, 0b00000000), {
    width: 3,
    height: 2,
    bitsPerComponent: 1,
    components: 1,
    decode: IDENTITY,
  });
  expect(allRows(image)).toEqual([
    [255, 0, 255],
    [0, 255, 0],
  ]);
});

test('desempaqueta RGB de 4 bits y aplica Decode invertido', () => {
  const image = unpackSamples(Uint8Array.of(0x0f, 0x0f, 0x00, 0xf0), {
    width: 2,
    height: 1,
    bitsPerComponent: 4,
    components: 3,
    decode: [1, 0, 0, 1, 1, 0],
  });
  expect(allRows(image)).toEqual([[255, 255, 255, 0, 0, 255]]);
});

test('desempaqueta 12 bits cruzando bytes y con relleno final', () => {
  const image = unpackSamples(Uint8Array.of(0xab, 0xcd, 0xef, 0x00), {
    width: 2,
    height: 1,
    bitsPerComponent: 12,
    components: 1,
    decode: IDENTITY,
  });
  const [row] = allRows(image);
  expect(row?.[0]).toBe(Math.round((0xabc / 0xfff) * 255));
  expect(row?.[1]).toBe(Math.round((0xdef / 0xfff) * 255));
});

test('desempaqueta 16 bits y aplica un Decode personalizado', () => {
  const image = unpackSamples(Uint8Array.of(0x80, 0x00, 0xff, 0xff), {
    width: 2,
    height: 1,
    bitsPerComponent: 16,
    components: 1,
    decode: [1, 0],
  });
  expect(allRows(image)).toEqual([[127, 0]]);
});

test('rechaza datos truncados y dimensiones fuera de los límites', () => {
  expect(() =>
    unpackSamples(Uint8Array.of(0), {
      width: 9,
      height: 1,
      bitsPerComponent: 1,
      components: 1,
      decode: IDENTITY,
    }),
  ).toThrow(ImageError);
  expect(() =>
    unpackSamples(new Uint8Array(0), {
      width: 100_000,
      height: 1,
      bitsPerComponent: 8,
      components: 1,
      decode: IDENTITY,
    }),
  ).toThrow(ImageError);
  expect(() =>
    unpackSamples(Uint8Array.of(0), {
      width: 1,
      height: 1,
      bitsPerComponent: 0,
      components: 1,
      decode: IDENTITY,
    }),
  ).toThrow(ImageError);
});

test('rows puede recorrerse directamente con next', () => {
  const image = unpackSamples(Uint8Array.of(255, 0, 128), {
    width: 3,
    height: 1,
    bitsPerComponent: 8,
    components: 1,
    decode: IDENTITY,
  });
  const iterator = image.rows();
  expect([...(iterator.next().value ?? [])]).toEqual([255, 0, 128]);
  expect(iterator.next().done).toBe(true);
});

test('desempaqueta filas de 1 bit más anchas que un byte con un Decode invertido', () => {
  const image = unpackSamples(Uint8Array.of(0b10110011, 0b01000000), {
    width: 11,
    height: 1,
    bitsPerComponent: 1,
    components: 1,
    decode: [1, 0],
  });
  expect(allRows(image)).toEqual([[0, 255, 0, 0, 255, 255, 0, 0, 255, 0, 255]]);
});
