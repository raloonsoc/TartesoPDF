import { describe, expect, test } from 'bun:test';
import { createJpxBudget } from '../src/images/jpx-budget.ts';
import { synthesize } from '../src/images/jpx-dwt.ts';
import { openJpxModule, type Samples } from '../src/images/jpx-module.ts';
import { buildTile } from '../src/images/jpx-geometry.ts';
import { emptyParameters, readQuantizationDefault } from '../src/images/jpx-markers.ts';
import { decodeJpx, type JpxImage } from '../src/images/jpx.ts';
import { fromBase64 } from './ccitt-fixtures.ts';
import { channelDefinitions, concatBytes, jp2, segment } from './jpx-builder.ts';
import {
  FEWER_FIRST_LEVELS,
  MIXED_TILE_LEVELS,
  ODD_COLUMN,
  ODD_ROW,
  ODD_SAMPLE,
  QUAD_IRREVERSIBLE,
  UNTRANSFORMED,
} from './jpx-fixtures.ts';

function read(image: JpxImage): number[] {
  const output: number[] = [];
  const rows = image.rows(image.colors);
  for (let row = rows.next(); !row.done; row = rows.next()) output.push(...row.value);
  return output;
}

function transformedSamples(width: number, height: number): number[] {
  return Array.from({ length: width * height }, (_, index) => {
    const x = index % width;
    const y = Math.floor(index / width);
    const luma = 100 + ((x * 3 + y) % 50) - 128;
    const blue = 118 + ((x + y * 2) % 30) - 128;
    const red = 123 + ((x * 2 + y) % 20) - 128;
    const green = luma - Math.floor((blue + red) / 4);
    return [red + green, green, blue + green].map((value) => value + 128);
  }).flat();
}

describe('parámetros por componente de JPEG 2000', () => {
  test.each([
    ['en la cabecera principal', FEWER_FIRST_LEVELS],
    ['en la cabecera de la baldosa', MIXED_TILE_LEVELS],
  ])('aplica COC y QCC con niveles distintos %s', (_name, fixture) => {
    const image = decodeJpx(fromBase64(fixture));

    expect(image.problem).toBeUndefined();
    expect(read(image)).toEqual(transformedSamples(24, 20));
  });

  test('deriva los exponentes de las subbandas de la única cuantización señalada', () => {
    const parameters = emptyParameters();
    readQuantizationDefault(Uint8Array.of(0x41, 13 << 3, 5), parameters);
    const main = {
      ...emptyParameters(),
      style: {
        levels: 3,
        blockWidth: 6,
        blockHeight: 6,
        blockStyle: 0,
        reversible: false,
        precincts: undefined,
      },
      quantization: parameters.quantization,
    };
    const size = {
      x0: 0,
      y0: 0,
      x1: 64,
      y1: 64,
      tileX: 0,
      tileY: 0,
      tileWidth: 64,
      tileHeight: 64,
      tilesWide: 1,
      tilesHigh: 1,
      components: [{ depth: 8, signed: false, xStep: 1, yStep: 1 }],
    };

    const { tile } = buildTile(size, main, emptyParameters(), size, createJpxBudget());
    const bands = tile.components[0]?.resolutions.flatMap((resolution) => resolution.bands);

    expect(bands?.map((band) => band.exponent)).toEqual([13, 13, 13, 13, 12, 12, 12, 11, 11, 11]);
    expect(bands?.every((band) => band.mantissa === 5)).toBe(true);
  });

  test('dibuja una imagen con cuantización derivada', () => {
    const data = fromBase64(QUAD_IRREVERSIBLE);
    const at = data.findIndex((byte, index) => byte === 0xff && data[index + 1] === 0x5c);
    const length = ((data[at + 2] ?? 0) << 8) | (data[at + 3] ?? 0);
    const derived = segment(
      0x5c,
      [((data[at + 4] ?? 0) & 0xe0) | 1],
      data.subarray(at + 5, at + 7),
    );
    const codestream = concatBytes(data.subarray(0, at), derived, data.subarray(at + 2 + length));
    const start = codestream.findIndex(
      (byte, index) => byte === 0xff && codestream[index + 1] === 0x4f,
    );

    const image = decodeJpx(codestream.subarray(start));

    expect(image.problem).toBeUndefined();
    expect(read(image)).toHaveLength(32 * 24 * 3);
  });
});

describe('muestra única en una posición impar', () => {
  test.each([
    ['en las dos direcciones', ODD_SAMPLE, [40]],
    ['en una columna', ODD_COLUMN, [40, 51, 62, 73, 84]],
    ['en una fila', ODD_ROW, [40, 77, 114, 151, 188]],
  ])('reconstruye el valor %s', (_name, fixture, expected) => {
    const image = decodeJpx(fromBase64(fixture));

    expect(read(image)).toEqual(expected);
  });

  test.each([
    ['reversible', true, 1, 0, 10],
    ['irreversible', false, 1, 1, 5],
  ] as const)('la síntesis %s lo divide entre dos', (_name, reversible, x0, y0, expected) => {
    const module = openJpxModule(1);
    const data = filled(module.reserve(1, reversible), 20);

    synthesize(module, data, { width: 1, height: 1, x0, y0 }, () => {});

    expect([...data]).toEqual([expected]);
  });
});

function filled(samples: Samples, value: number): Samples {
  samples.fill(value);
  return samples;
}

describe('cobro de la síntesis de ondículas', () => {
  test.each([
    ['reversible', true],
    ['irreversible', false],
  ])('la síntesis %s se detiene cuando el cobro falla', (_name, reversible) => {
    const module = openJpxModule(64 * 256);
    const data = filled(module.reserve(64 * 256, reversible), 9);
    let charges = 0;
    const grid = { width: 64, height: 256, x0: 0, y0: 0 };
    const charge = () => {
      charges += 1;
      if (charges > 1) throw new Error('plazo');
    };

    expect(() => synthesize(module, data, grid, charge)).toThrow('plazo');
    expect([...data.subarray(64 * 255)]).toEqual(new Array(64).fill(9));
  });
});

describe('canales de cdef', () => {
  test('un canal de tipo sin especificar no es color', () => {
    const definitions = channelDefinitions([0, 65_535, 65_535], [1, 0, 1], [2, 0, 2]);

    const image = decodeJpx(jp2(fromBase64(UNTRANSFORMED), definitions));

    expect(image.colors).toEqual([1, 2]);
    expect(image.opacity).toBeUndefined();
  });
});

describe('canales con un cdef parcial', () => {
  test('solo son color los canales que se definen como color', () => {
    const image = decodeJpx(
      jp2(fromBase64(UNTRANSFORMED), channelDefinitions([0, 0, 1], [1, 1, 0])),
    );

    expect(image.colors).toEqual([0]);
    expect(image.opacity?.channel).toBe(1);
  });

  test('si solo se define la opacidad, el resto de canales es color', () => {
    const image = decodeJpx(jp2(fromBase64(UNTRANSFORMED), channelDefinitions([2, 1, 0])));

    expect(image.colors).toEqual([0, 1]);
    expect(image.opacity?.channel).toBe(2);
  });
});
