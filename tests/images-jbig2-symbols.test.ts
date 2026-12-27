import { describe, expect, test } from 'bun:test';
import { createBitReader } from '../src/images/bit-reader.ts';
import { readHuffman, standardTable } from '../src/images/jbig2-huffman.ts';
import { ArithmeticEncoder, BitWriter, type Contexts, encodeMmr } from './jbig2-coders.ts';
import { huffmanAggregateData } from './jbig2-aggregate-fixtures.ts';
import { DRAWING, expectDrawing, HEIGHT, WIDTH } from './jbig2-drawing.ts';
import { blank, crop, encodeGeneric, NOMINAL_AT, pixel, type Rows } from './jbig2-fixtures.ts';
import { STANDARD_CODES, writeHuffman } from './jbig2-huffman-fixtures.ts';
import {
  HALFTONE,
  pageSegment,
  PATTERN_DICTIONARY,
  regionInfo,
  SYMBOL_DICTIONARY,
  segments,
  TABLES,
  TEXT,
  u16,
  u32,
} from './jbig2-segments.ts';
import {
  aggregateDictionaryData,
  BOTTOM_LEFT,
  BOTTOM_RIGHT,
  CUSTOM_TABLE_DATA,
  dictionaryData,
  huffmanDictionaryData,
  huffmanTextData,
  type HuffmanTextOptions,
  type Instance,
  textData,
  TOP_LEFT,
  TOP_RIGHT,
} from './jbig2-symbol-fixtures.ts';

const PAGE = pageSegment(WIDTH, HEIGHT);
const BANDS = [12, 14, 18, 20];
const COLUMNS = [20, 20, 20, 24, 24, 29];

const tiles: Rows[] = [];
const instances: Instance[] = [];
let top = 0;
for (const height of BANDS) {
  let left = 0;
  for (const width of COLUMNS) {
    instances.push({ id: tiles.length, x: left, y: top });
    tiles.push(crop(DRAWING, left, top, width, height));
    left += width;
  }
  top += height;
}

const degraded = (rows: Rows): Rows =>
  rows.map((row, y) => row.map((value, x) => ((x * 5 + y * 3) % 17 === 0 ? 1 - value : value)));
const widened = (rows: Rows): Rows => rows.map((row) => row.slice(0, -2));

const text = { symbols: tiles, instances, size: DRAWING };

function dictionary(data: number[], number = 1, references: number[] = []) {
  return { number, type: SYMBOL_DICTIONARY, references, data };
}

function region(data: number[], references: number[] = [1], number = 9) {
  return { number, type: TEXT, references, data };
}

describe('tablas de Huffman de la norma', () => {
  test.each(STANDARD_CODES.map((codes, index) => [index + 1, codes] as const))(
    'la tabla B.%i lee los extremos de cada línea',
    (number, codes) => {
      const values: (number | 'oob')[] = codes.lines.flatMap(([, bits, low, kind]) => {
        const span = Math.min(2 ** bits, 1000) - 1;
        return kind === 'below' ? [low, low - span] : [low, low + span];
      });
      if (codes.outOfBand !== undefined) values.push('oob');
      const writer = new BitWriter();
      for (const value of values) writeHuffman(writer, codes, value);
      const reader = createBitReader(writer.finish());
      const table = standardTable(number);

      expect(values.map(() => readHuffman(reader, table) ?? 'oob')).toEqual(values);
    },
  );
});

describe('diccionarios de símbolos y regiones de texto', () => {
  test.each([0, 1, 2, 3])('aritméticos con la plantilla %i dan el mismo dibujo', (template) => {
    expectDrawing(
      segments(PAGE, dictionary(dictionaryData(tiles, { template })), region(textData(text))),
    );
  });

  const corners = [BOTTOM_LEFT, TOP_LEFT, BOTTOM_RIGHT, TOP_RIGHT].flatMap((corner) =>
    [false, true].flatMap((transposed) =>
      [1, 4].map((strips) => [corner, transposed, strips] as const),
    ),
  );

  test.each(corners)(
    'con la esquina %i, transpuesta %s y franjas de %i dan el mismo dibujo',
    (corner, transposed, strips) => {
      const options = { ...text, corner, transposed, strips, offset: -3 };

      expectDrawing(segments(PAGE, dictionary(dictionaryData(tiles)), region(textData(options))));
      expectDrawing(
        segments(PAGE, dictionary(huffmanDictionaryData(tiles)), region(huffmanTextData(options))),
      );
    },
  );

  const tables: Partial<HuffmanTextOptions>[] = [
    { firstTable: 7, deltaTable: 9, stripTable: 12 },
    { deltaTable: 10, stripTable: 13 },
  ];

  test.each(tables)('de Huffman con %o dan el mismo dibujo', (selection) => {
    const symbols = huffmanDictionaryData(tiles, {
      collective: 'mmr',
      heightTable: 5,
      widthTable: 3,
    });

    expectDrawing(
      segments(PAGE, dictionary(symbols), region(huffmanTextData({ ...text, ...selection }))),
    );
  });

  test('con una tabla propia dan el mismo dibujo', () => {
    const symbols = huffmanDictionaryData(tiles.slice(0, 6), { heightTable: 'custom' });
    const rest = huffmanDictionaryData(tiles.slice(6));

    expectDrawing(
      segments(
        PAGE,
        { number: 1, type: TABLES, data: CUSTOM_TABLE_DATA },
        dictionary(symbols, 2, [1]),
        dictionary(rest, 3),
        region(huffmanTextData(text), [2, 3]),
      ),
    );
  });

  test.each(['uncompressed', 'mmr'] as const)(
    'admiten un mapa de bits colectivo %s más ancho que una imagen',
    (collective) => {
      const many = Array.from({ length: 700 }, () => blank(100, 1, 1));
      const data = huffmanDictionaryData([...many, DRAWING.slice(0, 1).map((row) => [...row])], {
        collective,
        widthTable: 3,
      });
      const one = huffmanTextData({
        symbols: [...many, DRAWING.slice(0, 1)],
        instances: [{ id: 700, x: 0, y: 0 }],
        size: DRAWING.slice(0, 1),
      });

      expectDrawing(
        segments(pageSegment(WIDTH, 1), dictionary(data), region(one)),
        undefined,
        DRAWING.slice(0, 1),
      );
    },
  );

  test.each([
    ['aritmético', textData],
    ['de Huffman', huffmanTextData],
  ])('con refinamiento de texto %s dan el mismo dibujo', (_name, encode) => {
    const symbols = tiles.map((tile, id) => (id % 2 === 0 ? degraded(tile) : widened(tile)));
    const refined = instances.map((instance) => ({
      ...instance,
      refined: tiles[instance.id] ?? [],
    }));
    const data = encode({ symbols, instances: refined, size: DRAWING, refine: true });

    expectDrawing(segments(PAGE, dictionary(dictionaryData(symbols)), region(data)));
  });

  test('importan, refinan, agregan y exportan símbolos de otro diccionario', () => {
    const halves = tiles.slice(0, 4).flatMap((tile) => {
      const height = tile.length;
      const width = tile[0]?.length ?? 0;
      return [crop(tile, 0, 0, 9, height), crop(tile, 9, 0, width - 9, height)];
    });
    const rough = tiles.slice(4).map(degraded);
    const inputs = [...halves, ...rough];
    const aggregated = tiles.map((tile, index) =>
      index < 4
        ? {
            kind: 'aggregate' as const,
            rows: tile,
            parts: [
              { id: index * 2, x: 0 },
              { id: index * 2 + 1, x: 9 },
            ],
          }
        : { kind: 'refine' as const, rows: tile, id: 8 + index - 4 },
    );
    const second = aggregateDictionaryData(inputs, aggregated);

    expectDrawing(
      segments(
        PAGE,
        dictionary(dictionaryData(inputs)),
        dictionary(second, 2, [1]),
        region(textData(text), [2]),
      ),
    );
  });

  test('de Huffman refinan y agregan símbolos de otro diccionario', () => {
    const halves = tiles.slice(0, 4).flatMap((tile) => {
      const height = tile.length;
      const width = tile[0]?.length ?? 0;
      return [crop(tile, 0, 0, 9, height), crop(tile, 9, 0, width - 9, height)];
    });
    const inputs = [...halves, ...tiles.slice(4).map(degraded)];
    const built = tiles.map((tile, index) =>
      index < 4
        ? {
            kind: 'aggregate' as const,
            rows: tile,
            parts: [
              { id: index * 2, x: 0 },
              { id: index * 2 + 1, x: 9 },
            ],
          }
        : { kind: 'refine' as const, rows: tile, id: 8 + index - 4 },
    );
    const second = huffmanAggregateData(inputs, built);

    expectDrawing(
      segments(
        PAGE,
        dictionary(dictionaryData(inputs)),
        dictionary(second, 2, [1]),
        region(huffmanTextData(text), [2]),
      ),
    );
  });

  test('reexportan símbolos importados y reutilizan los contextos retenidos', () => {
    const contexts: Contexts = new Map();
    const first = dictionaryData(tiles.slice(0, 12), { contexts, retain: true });
    const second = dictionaryData(tiles.slice(12), {
      contexts,
      reuse: true,
      imported: 12,
      exported: tiles.map((_, index) => index),
    });

    expectDrawing(
      segments(PAGE, dictionary(first), dictionary(second, 2, [1]), region(textData(text), [2])),
    );
  });

  test('toman los símbolos comunes de /JBIG2Globals', () => {
    expectDrawing(
      segments(PAGE, region(textData(text))),
      segments(dictionary(dictionaryData(tiles))),
    );
  });

  test('ignoran las instancias de más', () => {
    const data = textData({ ...text, instances: [...instances, { id: 0, x: 130, y: 60 }] });
    data.splice(19, 4, ...u32(instances.length));

    expectDrawing(segments(PAGE, dictionary(dictionaryData(tiles)), region(data)));
  });
});

const CELL = 8;
const COLUMNS_8 = Math.ceil(WIDTH / CELL);
const ROWS_8 = HEIGHT / CELL;
const cells: Rows[] = [];
for (let row = 0; row < ROWS_8; row++) {
  for (let column = 0; column < COLUMNS_8; column++) {
    cells.push(crop(DRAWING, column * CELL, row * CELL, CELL, CELL));
  }
}
const patterns = [...new Map(cells.map((cell) => [String(cell), cell])).values()];
const valueAt = (column: number, row: number): number =>
  patterns.findIndex((pattern) => String(pattern) === String(cells[row * COLUMNS_8 + column]));

function patternData(mmr: boolean, template: number): number[] {
  const collective = Array.from({ length: CELL }, (_, y) =>
    patterns.flatMap((pattern) => pattern[y] ?? []),
  );
  const flags = (mmr ? 1 : 0) | (template << 1);
  const header = [flags, CELL, CELL, ...u32(patterns.length - 1)];
  if (mmr) return [...header, ...encodeMmr(collective, false)];
  const encoder = new ArithmeticEncoder();
  const adaptive = (NOMINAL_AT[template] ?? []).map((offset, index) =>
    index === 0 ? ([-CELL, 0] as const) : offset,
  );
  encodeGeneric(encoder, new Map(), collective, { template, adaptive });
  return [...header, ...encoder.finish()];
}

type Grid = {
  readonly width: number;
  readonly height: number;
  readonly values: readonly (readonly number[])[];
  readonly x: number;
  readonly y: number;
  readonly stepX: number;
  readonly stepY: number;
  readonly skip?: Rows;
};

function halftoneData(grid: Grid, mmr: boolean, template = 0): number[] {
  const bits = Math.ceil(Math.log2(patterns.length));
  const flags = (mmr ? 1 : 0) | (template << 1) | (grid.skip === undefined ? 0 : 8);
  const body: number[] = [];
  const encoder = new ArithmeticEncoder();
  const contexts: Contexts = new Map();
  const adaptive = (NOMINAL_AT[template] ?? []).map((offset, index) =>
    index === 0 ? ([template <= 1 ? 3 : 2, -1] as const) : offset,
  );
  let above = blank(grid.width, grid.height);
  for (let bit = bits - 1; bit >= 0; bit--) {
    const plane = grid.values.map((row) => row.map((value) => (value >> bit) & 1));
    const coded = plane.map((row, y) =>
      row.map((value, x) => (grid.skip && pixel(grid.skip, x, y) ? 0 : value ^ pixel(above, x, y))),
    );
    if (mmr) body.push(...encodeMmr(coded));
    else {
      const options =
        grid.skip === undefined ? { template, adaptive } : { template, adaptive, skip: grid.skip };
      encodeGeneric(encoder, contexts, coded, options);
    }
    above = plane;
  }
  return [
    ...regionInfo(DRAWING),
    flags,
    ...u32(grid.width),
    ...u32(grid.height),
    ...u32(grid.x >>> 0),
    ...u32(grid.y >>> 0),
    ...u16(grid.stepX),
    ...u16(grid.stepY),
    ...(mmr ? body : encoder.finish()),
  ];
}

const straight: Grid = {
  width: COLUMNS_8,
  height: ROWS_8,
  values: Array.from({ length: ROWS_8 }, (_, row) =>
    Array.from({ length: COLUMNS_8 }, (_unused, column) => valueAt(column, row)),
  ),
  x: 0,
  y: 0,
  stepX: CELL * 256,
  stepY: 0,
};

const turned: Grid = {
  width: ROWS_8,
  height: COLUMNS_8,
  values: Array.from({ length: COLUMNS_8 }, (_, column) =>
    Array.from({ length: ROWS_8 }, (_unused, step) => valueAt(column, ROWS_8 - 1 - step)),
  ),
  x: 0,
  y: (ROWS_8 - 1) * CELL * 256,
  stepX: 0,
  stepY: CELL * 256,
};

const skipped: Grid = {
  ...straight,
  width: COLUMNS_8 + 2,
  height: ROWS_8 + 1,
  values: Array.from({ length: ROWS_8 + 1 }, (_, row) =>
    Array.from({ length: COLUMNS_8 + 2 }, (_unused, column) =>
      row < ROWS_8 && column < COLUMNS_8 ? valueAt(column, row) : 0,
    ),
  ),
  skip: Array.from({ length: ROWS_8 + 1 }, (_, row) =>
    Array.from({ length: COLUMNS_8 + 2 }, (_unused, column) =>
      row < ROWS_8 && column < COLUMNS_8 ? 0 : 1,
    ),
  ),
};

describe('semitonos', () => {
  const halftone = (data: number[], pattern = patternData(true, 0)) =>
    segments(
      PAGE,
      { number: 1, type: PATTERN_DICTIONARY, data: pattern },
      { number: 2, type: HALFTONE, references: [1], data },
    );

  test.each([0, 1, 2, 3])('aritméticos con la plantilla %i dan el mismo dibujo', (template) => {
    expectDrawing(halftone(halftoneData(straight, false, template), patternData(false, template)));
  });

  test.each([
    ['rejilla recta', straight],
    ['rejilla girada', turned],
  ])('con MMR y %s dan el mismo dibujo', (_name, grid) => {
    expectDrawing(halftone(halftoneData(grid, true)));
    expectDrawing(halftone(halftoneData(grid, false)));
  });

  test.each([0, 3])('saltan las casillas que caen fuera con la plantilla %i', (template) => {
    expectDrawing(halftone(halftoneData(skipped, false, template)));
  });

  test('un diccionario de patrones que falta no tira la página', () => {
    const data = segments(PAGE, {
      number: 2,
      type: HALFTONE,
      references: [1],
      data: halftoneData(straight, true),
    });

    expect(() => expectDrawing(data)).toThrow();
  });
});
