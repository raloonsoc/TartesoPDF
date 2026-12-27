import { describe, expect, test } from 'bun:test';
import { createJpxBudget } from '../src/images/jpx-budget.ts';
import { synthesizeIrreversible, synthesizeReversible } from '../src/images/jpx-dwt.ts';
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

  test.each([['reversible', new Int32Array([20]), synthesizeReversible]] as const)(
    'la síntesis %s lo divide entre dos',
    (_name, data, synthesize) => {
      synthesize(data, { width: 1, height: 1, x0: 1, y0: 0 }, () => {});

      expect([...data]).toEqual([10]);
    },
  );

  test('la síntesis irreversible lo divide entre dos en cada dirección', () => {
    const data = new Float32Array([20]);

    synthesizeIrreversible(data, { width: 1, height: 1, x0: 1, y0: 1 }, () => {});

    expect([...data]).toEqual([5]);
  });
});

describe('cobro de la síntesis de ondículas', () => {
  test.each([
    ['reversible', new Int32Array(64 * 256).fill(9), synthesizeReversible],
    ['irreversible', new Float32Array(64 * 256).fill(9), synthesizeIrreversible],
  ] as const)('la síntesis %s se detiene cuando el cobro falla', (_name, data, synthesize) => {
    let charges = 0;
    const grid = { width: 64, height: 256, x0: 0, y0: 0 };
    const charge = () => {
      charges += 1;
      if (charges > 1) throw new Error('plazo');
    };

    expect(() =>
      (synthesize as typeof synthesizeReversible)(data as Int32Array, grid, charge),
    ).toThrow('plazo');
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
