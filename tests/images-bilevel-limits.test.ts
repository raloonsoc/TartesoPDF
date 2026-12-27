import { describe, expect, test } from 'bun:test';
import { decodeCcitt } from '../src/images/ccitt.ts';
import { decodeJbig2 } from '../src/images/jbig2.ts';
import { fromBase64, NOISE_G4 } from './ccitt-fixtures.ts';
import { BitWriter } from './jbig2-coders.ts';
import { DRAWING, HEIGHT, WIDTH } from './jbig2-drawing.ts';
import { standard, writeHuffman } from './jbig2-huffman-fixtures.ts';
import {
  GENERIC,
  HALFTONE,
  pageSegment,
  PATTERN_DICTIONARY,
  SYMBOL_DICTIONARY,
  segments,
  u16,
  u32,
} from './jbig2-segments.ts';
import { crop, type Rows } from './jbig2-fixtures.ts';
import { halftoneData, patternData } from './jbig2-halftone-fixtures.ts';

function charged(data: Uint8Array, width = WIDTH, height = HEIGHT) {
  let units = 0;
  const result = decodeJbig2(data, undefined, width, height, (amount) => {
    units += amount;
  });
  return { units, problem: result.problem };
}

const emptyMmr = (width: number, height: number) => [
  ...u32(width),
  ...u32(height),
  ...u32(0),
  ...u32(0),
  0,
  1,
];

function hugeDictionary(count: number): number[] {
  const writer = new BitWriter();
  writeHuffman(writer, standard(4), 1);
  writeHuffman(writer, standard(2), 1);
  for (let index = 1; index < count; index++) writeHuffman(writer, standard(2), 0);
  writeHuffman(writer, standard(2), 'oob');
  writeHuffman(writer, standard(1), 0);
  writer.align();
  writer.bytes(new Uint8Array(Math.ceil(count / 8)));
  writeHuffman(writer, standard(1), 0);
  writeHuffman(writer, standard(1), count);
  return [...u16(1), ...u32(count), ...u32(count), ...writer.finish()];
}

describe('trabajo de JBIG2', () => {
  test('cobra el área de una región MMR antes de decodificarla', () => {
    const data = segments(pageSegment(8, 8), {
      number: 1,
      type: GENERIC,
      data: emptyMmr(1000, 1000),
    });

    expect(charged(data, 8, 8).units).toBeGreaterThanOrEqual(1_000_000);
  });

  test('corta una región MMR que no cabe en el presupuesto', () => {
    const data = segments(pageSegment(8, 8), {
      number: 1,
      type: GENERIC,
      data: emptyMmr(30_000, 15_000),
    });

    expect(charged(data, 8, 8).problem).toContain('presupuesto de trabajo');
  });

  test('cobra el área de la página cada vez que la pinta de negro', () => {
    const page = pageSegment(1000, 1000, 4);
    const data = segments(page, page, page);

    expect(charged(data, 1000, 1000).units).toBeGreaterThanOrEqual(3_000_000);
  });

  test('cobra cada símbolo que importa un diccionario repetido', () => {
    const count = 1000;
    const once = segments(
      pageSegment(8, 8),
      { number: 1, type: SYMBOL_DICTIONARY, data: hugeDictionary(count) },
      { number: 2, type: SYMBOL_DICTIONARY, references: [1], data: hugeDictionary(1) },
    );
    const repeated = segments(
      pageSegment(8, 8),
      { number: 1, type: SYMBOL_DICTIONARY, data: hugeDictionary(count) },
      { number: 2, type: SYMBOL_DICTIONARY, references: [1, 1, 1, 1], data: hugeDictionary(1) },
    );

    expect(charged(repeated, 8, 8).units - charged(once, 8, 8).units).toBeGreaterThanOrEqual(
      3 * count,
    );
  });

  test('exporta más de 200.000 símbolos sin desbordar la pila', () => {
    const data = segments(pageSegment(8, 8), {
      number: 1,
      type: SYMBOL_DICTIONARY,
      data: hugeDictionary(200_001),
    });

    expect(charged(data, 8, 8).problem).toBeUndefined();
  });

  test('usa un solo diccionario de patrones aunque se remita varias veces', () => {
    const cells: Rows[] = [crop(DRAWING, 0, 0, 8, 8), crop(DRAWING, 8, 0, 8, 8)];
    const data = segments(
      pageSegment(16, 8),
      { number: 1, type: PATTERN_DICTIONARY, data: patternData(cells) },
      {
        number: 2,
        type: HALFTONE,
        references: [1, 1, 1, 1],
        data: halftoneData({ width: 16, height: 8, patterns: 2, value: (column) => column }),
      },
    );

    const result = decodeJbig2(data, undefined, 16, 8);

    expect(result.problem).toBeUndefined();
    expect([...result.bitmap.data]).toEqual(
      crop(DRAWING, 0, 0, 16, 8).flatMap((row) =>
        [0, 8].map((start) =>
          row.slice(start, start + 8).reduce((byte, bit) => (byte << 1) | bit, 0),
        ),
      ),
    );
  });

  test('deja pasar el error de chargeWork', () => {
    const data = segments(pageSegment(WIDTH, HEIGHT), {
      number: 1,
      type: GENERIC,
      data: emptyMmr(WIDTH, HEIGHT),
    });
    const stop = new Error('presupuesto de página agotado');

    expect(() =>
      decodeJbig2(data, undefined, WIDTH, HEIGHT, () => {
        throw stop;
      }),
    ).toThrow(stop);
  });
});

describe('trabajo de CCITT', () => {
  const parameters = {
    k: -1,
    endOfLine: false,
    encodedByteAlign: false,
    columns: WIDTH,
    rows: 0,
    endOfBlock: true,
    blackIs1: false,
    damagedRowsBeforeError: 0,
  };

  test('cobra cada fila a medida que avanza', () => {
    const charges: number[] = [];

    decodeCcitt(fromBase64(NOISE_G4), parameters, HEIGHT, (units) => {
      charges.push(units);
    });

    expect(charges).toEqual(Array.from({ length: HEIGHT }, () => WIDTH));
  });
});
