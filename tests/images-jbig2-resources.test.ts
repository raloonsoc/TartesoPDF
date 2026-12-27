import { describe, expect, test } from 'bun:test';
import { MAX_JBIG2_RETAINED_BYTES } from '../src/images/image-limits.ts';
import { decodeJbig2 } from '../src/images/jbig2.ts';
import { createBudget } from '../src/images/jbig2-budget.ts';
import { decodeMmr } from '../src/images/jbig2-mmr.ts';
import { readSegment } from '../src/images/jbig2-segments.ts';
import { DRAWING } from './jbig2-drawing.ts';
import { crop, type Rows } from './jbig2-fixtures.ts';
import { halftoneData, patternData } from './jbig2-halftone-fixtures.ts';
import {
  GENERIC,
  HALFTONE,
  pageSegment,
  PATTERN_DICTIONARY,
  REFINEMENT,
  regionInfo,
  SYMBOL_DICTIONARY,
  segments,
  TABLES,
  u16,
  u32,
} from './jbig2-segments.ts';

const PAGE = pageSegment(8, 8);
const TABLE_LINES = 131_000;

function problemOf(data: Uint8Array): string | undefined {
  return decodeJbig2(data, undefined, 8, 8).problem;
}

function tableData(): Uint8Array {
  const data = new Uint8Array(9 + TABLE_LINES / 4 + 8).fill(0xaa);
  data[0] = 0;
  data.set(u32(0), 1);
  data.set(u32(TABLE_LINES), 5);
  return data;
}

const emptyDictionary = (flags: number) => [
  ...u16(flags),
  3,
  0xff,
  0xfd,
  0xff,
  2,
  0xfe,
  0xfe,
  0xfe,
  ...u32(0),
  ...u32(0),
  0xff,
  0xac,
];

describe('memoria retenida por JBIG2', () => {
  test('acota el conjunto de las tablas de Huffman', () => {
    const table = tableData();
    const tables = Array.from({ length: 40 }, (_, index) => ({
      number: index + 1,
      type: TABLES,
      data: table,
    }));

    expect(problemOf(segments(PAGE, ...tables))).toContain('presupuesto de memoria');
  }, 30_000);

  test('acota el conjunto de los contextos retenidos', () => {
    const dictionaries = Array.from({ length: 4000 }, (_, index) => ({
      number: (index % 200) + 1,
      type: SYMBOL_DICTIONARY,
      data: emptyDictionary(0x200),
    }));

    expect(problemOf(segments(PAGE, ...dictionaries))).toContain('presupuesto de memoria');
  }, 30_000);

  test('admite diccionarios vacíos sin contextos retenidos', () => {
    const data = segments(PAGE, { number: 1, type: SYMBOL_DICTIONARY, data: emptyDictionary(0) });

    expect(problemOf(data)).toBeUndefined();
  });
});

function largestCharge(data: Uint8Array, width: number, height: number): number {
  let largest = 0;
  decodeJbig2(data, undefined, width, height, (units) => {
    largest = Math.max(largest, units);
  });
  return largest;
}

const SIDE = 1024;
const ROW_BOUND = SIDE * 8;
const regionHeader = [...u32(SIDE), ...u32(SIDE), ...u32(0), ...u32(0), 0];
const noise = Array.from({ length: 4096 }, (_, index) => (index * 37) & 0x7f);

describe('el plazo se mira dentro de una región', () => {
  const page = pageSegment(8, 8);
  const cells: Rows[] = [crop(DRAWING, 0, 0, 8, 8), crop(DRAWING, 8, 0, 8, 8)];

  test.each([
    [
      'genérica aritmética',
      segments(page, {
        number: 1,
        type: GENERIC,
        data: [...regionHeader, 4, 2, 255, ...noise],
      }),
    ],
    [
      'genérica MMR',
      segments(page, {
        number: 1,
        type: GENERIC,
        data: [...regionHeader, 1, ...new Array(SIDE / 8 + 4).fill(0xff)],
      }),
    ],
    [
      'de refinamiento',
      segments(page, { number: 1, type: REFINEMENT, data: [...regionHeader, 1, ...noise] }),
    ],
    [
      'de semitonos',
      segments(
        page,
        { number: 1, type: PATTERN_DICTIONARY, data: patternData(cells) },
        {
          number: 2,
          type: HALFTONE,
          references: [1],
          data: halftoneData({ width: SIDE, height: 8, patterns: 2, value: () => 1 }),
        },
      ),
    ],
  ])('carga por filas una región %s', (_name, data) => {
    expect(largestCharge(data, 8, 8)).toBeLessThanOrEqual(ROW_BOUND);
  });
});

describe('segmentos de longitud desconocida', () => {
  const header = [...u32(1), GENERIC, 0, 1, ...u32(0xffffffff)];
  const rows = u32(8);

  test.each([
    ['plantilla 0', [0, 3, 255, 172, 255, 2, 254, 254, 254]],
    ['plantilla 0 extendida', [16, ...new Array(23).fill(255), 172]],
    ['plantilla 1', [2, 3, 255]],
    ['plantilla 2', [4, 2, 255]],
    ['plantilla 3', [6, 2, 255]],
  ])('no confunde los píxeles AT de la %s con la marca de fin', (_name, start) => {
    const body = [...regionInfo(DRAWING), ...start, 172, 0, 0, 255, 172, ...rows];
    const data = Uint8Array.from([...header, ...body, 9, 9, 9]);

    const { segment } = readSegment(data);

    expect(segment.data.length).toBe(body.length);
  });
});

test('admite una página del tamaño de un A0 a 600 ppp', () => {
  const width = 19_866;
  const height = 28_087;

  const result = decodeJbig2(segments(pageSegment(width, height)), undefined, width, height);

  expect(result.problem).toBeUndefined();
}, 30_000);

describe('líneas de trabajo de las regiones MMR', () => {
  test('se cobran como memoria una vez y se reutilizan', () => {
    const columns = 1 << 20;
    const budget = createBudget();
    const row = Uint8Array.of(0x80);

    decodeMmr(row, columns, 1, budget);
    const spent = MAX_JBIG2_RETAINED_BYTES - budget.retained;
    const lines = budget.mmrLines;
    decodeMmr(row, columns, 1, budget);

    expect(spent).toBeGreaterThanOrEqual(2 * 4 * columns);
    expect(budget.retained).toBe(MAX_JBIG2_RETAINED_BYTES - spent);
    expect(budget.mmrLines).toBe(lines);
  });
});
