import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { Surface } from '../src/raster/surface.ts';
import { runEngine } from './engine-run.ts';
import { encodeAscii85 } from './filter-fixtures.ts';
import {
  bytesOf,
  meshDictionary,
  packRecords,
  patch,
  type Point,
  rectangleBoundary,
  renderMesh,
  vertex,
} from './mesh-fixtures.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const ABOVE_VERTEX_LIMIT = (1 << 18) + 1;
const ABOVE_PATCH_LIMIT = (1 << 14) + 1;
const SLOW_TEST_MILLISECONDS = 60_000;
const MEBIBYTE = 1024 * 1024;

const FLATE = { Filter: '/FlateDecode' };
const UV_COLORS = [
  [0, 0, 0],
  [255, 0, 0],
  [255, 255, 0],
  [0, 255, 0],
];

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function repeated(record: Uint8Array, times: number): Uint8Array {
  const result = new Uint8Array(record.length * times);
  for (let index = 0; index < times; index++) result.set(record, index * record.length);
  return result;
}

function rgbAt(surface: Surface, x: number, y: number): number[] {
  const offset = ((surface.height - 1 - y) * surface.width + x) * 4;
  return [...surface.pixels.subarray(offset, offset + 3)];
}

const TRIANGLES = packRecords([
  vertex(0, [10, 10], [255, 0, 0]),
  vertex(0, [90, 10], [0, 255, 0]),
  vertex(0, [10, 90], [0, 0, 255]),
  vertex(1, [90, 90], [255, 255, 0]),
  vertex(2, [20, 40], [0, 255, 255]),
  vertex(0, [5, 50], [9, 200, 9]),
  vertex(0, [95, 45], [200, 9, 9]),
  vertex(0, [50, 97], [9, 9, 200]),
]);

const NOTHING_TRIANGLE = packRecords([
  vertex(0, [1, 1], [0, 0, 0]),
  vertex(0, [1, 1], [0, 0, 0]),
  vertex(0, [1, 1], [0, 0, 0]),
]);

function freeFormPadded(head: Uint8Array, tail: Uint8Array = new Uint8Array(0)): Uint8Array {
  return joined([head, repeated(NOTHING_TRIANGLE, Math.ceil(ABOVE_VERTEX_LIMIT / 3)), tail]);
}

const TINT = {
  Function: '<< /FunctionType 2 /Domain [0 1] /N 3 /C0 [1 0 0] /C1 [0 0 1] >>',
  Decode: '[0 255 0 255 0 1]',
};

function tintVertex(flag: number, point: Point, value: number): number[][] {
  return [bytesOf([flag, point[0], point[1], value]).map(([byte]) => byte)];
}

describe('mallas que no caben en los topes de la malla guardada', () => {
  test('una malla de tipo 4 con más vértices se pinta igual que sin ellos', () => {
    const expected = renderMesh({ dictionary: meshDictionary(4), data: TRIANGLES });
    const result = renderMesh({
      dictionary: meshDictionary(4, FLATE),
      data: deflateSync(freeFormPadded(TRIANGLES)),
    });
    expect(result.problems).toEqual([]);
    expect(result.surface.pixels).toEqual(expected.surface.pixels);
  });

  test('el último triángulo gana aunque llegue mucho después', () => {
    const red = packRecords([
      vertex(0, [10, 10], [255, 0, 0]),
      vertex(0, [90, 10], [255, 0, 0]),
      vertex(0, [10, 90], [255, 0, 0]),
    ]);
    const blue = packRecords([
      vertex(0, [10, 10], [0, 0, 255]),
      vertex(0, [50, 10], [0, 0, 255]),
      vertex(0, [10, 50], [0, 0, 255]),
    ]);
    const result = renderMesh({
      dictionary: meshDictionary(4, FLATE),
      data: deflateSync(freeFormPadded(red, blue)),
    });
    expect(result.problems).toEqual([]);
    expect(rgbAt(result.surface, 20, 20)).toEqual([0, 0, 255]);
    expect(rgbAt(result.surface, 60, 20)).toEqual([255, 0, 0]);
  });

  test('una retícula de triángulos menores que un píxel no deja huecos', () => {
    const side = 601;
    const data = new Uint8Array(side * side * 7);
    const view = new DataView(data.buffer);
    for (let row = 0; row < side; row++) {
      for (let column = 0; column < side; column++) {
        const offset = (row * side + column) * 7;
        const edge = row === 0 || column === 0 || row === side - 1 || column === side - 1;
        const jitter = edge ? 0 : ((row * 7 + column * 13) % 11) - 5;
        view.setUint16(offset, Math.round(6554 + (column * 52428) / (side - 1)) + jitter * 8);
        view.setUint16(offset + 2, Math.round(6554 + (row * 52428) / (side - 1)) - jitter * 8);
        data[offset + 4] = 255;
      }
    }
    const result = renderMesh({
      dictionary: meshDictionary(5, {
        ...FLATE,
        BitsPerCoordinate: '16',
        VerticesPerRow: String(side),
        Decode: '[0 100 0 100 0 1 0 1 0 1]',
      }),
      data: deflateSync(data),
    });
    expect(result.problems).toEqual([]);
    for (let y = 11; y < 89; y++) {
      for (let x = 11; x < 89; x++) expect(rgbAt(result.surface, x, y)).toEqual([255, 0, 0]);
    }
    expect(rgbAt(result.surface, 5, 50)).toEqual([255, 255, 255]);
  });

  test('una retícula que llega en otro filtro se lee por filas sin perder el orden', () => {
    const corners = [
      [10, 10, 255, 0, 0],
      [90, 10, 0, 255, 0],
      [10, 90, 0, 0, 255],
      [90, 90, 255, 255, 0],
    ];
    const rows = [...corners, ...corners.slice(2)];
    const data = packRecords(rows.map((record) => bytesOf(record)));
    const padding = repeated(data.slice(-10), ABOVE_VERTEX_LIMIT);
    const expected = renderMesh({ dictionary: meshDictionary(5), data });
    const result = renderMesh({
      dictionary: meshDictionary(5, { Filter: '[/ASCII85Decode /FlateDecode]' }),
      data: encodeAscii85(deflateSync(joined([data, padding]))),
    });
    expect(result.problems).toEqual([]);
    expect(result.surface.pixels).toEqual(expected.surface.pixels);
  });

  test('la función se aplica al parámetro interpolado, con el mismo resultado', () => {
    const head = joined(
      [tintVertex(0, [10, 10], 0), tintVertex(0, [90, 10], 255), tintVertex(0, [10, 90], 128)].map(
        ([record]) => Uint8Array.from(record ?? []),
      ),
    );
    const nothing = repeated(Uint8Array.from([0, 1, 1, 0]), ABOVE_VERTEX_LIMIT + 1);
    const expected = renderMesh({ dictionary: meshDictionary(4, TINT), data: head });
    const result = renderMesh({
      dictionary: meshDictionary(4, { ...TINT, ...FLATE }),
      data: deflateSync(joined([head, nothing])),
    });
    expect(result.problems).toEqual([]);
    expect(result.surface.pixels).toEqual(expected.surface.pixels);
  });

  for (const [type, boundary] of [
    [6, 0],
    [7, 4],
  ] as const) {
    test(`una malla de tipo ${type} con más parches se pinta igual que sin ellos`, () => {
      const inner: Point[] = Array.from({ length: boundary }, () => [50, 50]);
      const folded: Point[] = [
        [10, 10],
        [10, 40],
        [10, 60],
        [10, 90],
        [60, 90],
        [30, 90],
        [90, 90],
        [90, 60],
        [90, 40],
        [90, 10],
        [40, 10],
        [60, 10],
      ];
      const head = [patch(0, [...folded, ...inner], UV_COLORS)];
      const tiny = patch(0, [...rectangleBoundary(1, 1, 0), ...inner], UV_COLORS);
      const many = Array.from({ length: ABOVE_PATCH_LIMIT }, () => tiny);
      const expected = renderMesh({
        dictionary: meshDictionary(type),
        data: packRecords([...head, ...many.slice(0, ABOVE_PATCH_LIMIT - 2)]),
      });
      const result = renderMesh({
        dictionary: meshDictionary(type, FLATE),
        data: deflateSync(packRecords([...head, ...many])),
      });
      expect(result.problems).toEqual([]);
      expect(result.surface.pixels).toEqual(expected.surface.pixels);
    });
  }

  test('una malla truncada dibuja lo que hay y lo anota', () => {
    const data = freeFormPadded(TRIANGLES);
    const result = renderMesh({
      dictionary: meshDictionary(4, FLATE),
      data: deflateSync(data.subarray(0, data.length - 3)),
    });
    expect(result.problems.join(' ')).toContain('truncad');
    expect(rgbAt(result.surface, 30, 30)).not.toEqual([255, 255, 255]);
  });

  test('una paleta indexada se expande en cada vértice igual que guardada', () => {
    const dictionary = {
      ColorSpace: '[/Indexed /DeviceRGB 2 <FF000000FF000000FF>]',
      Decode: '[0 255 0 255 0 255]',
    };
    const head = [bytesOf([0, 10, 10, 0]), bytesOf([0, 90, 10, 1]), bytesOf([0, 10, 90, 2])];
    const nothing = Array.from({ length: ABOVE_VERTEX_LIMIT + 1 }, () => bytesOf([0, 1, 1, 0]));
    const expected = renderMesh({
      dictionary: meshDictionary(4, dictionary),
      data: packRecords(head),
    });
    const result = renderMesh({
      dictionary: meshDictionary(4, { ...dictionary, ...FLATE }),
      data: deflateSync(packRecords([...head, ...nothing])),
    });
    expect(result.problems).toEqual([]);
    expect(rgbAt(result.surface, 15, 15)).not.toEqual([255, 255, 255]);
    expect(result.surface.pixels).toEqual(expected.surface.pixels);
  });

  test('un predictor PNG se deshace mientras se lee', () => {
    const rowBytes = 6;
    const data = freeFormPadded(NOTHING_TRIANGLE, TRIANGLES);
    const length = data.length - (data.length % rowBytes);
    const predicted = new Uint8Array((length / rowBytes) * (rowBytes + 1));
    for (let row = 0; row < length / rowBytes; row++) {
      predicted[row * (rowBytes + 1)] = 2;
      for (let column = 0; column < rowBytes; column++) {
        const at = row * rowBytes + column;
        const above = row === 0 ? 0 : (data[at - rowBytes] ?? 0);
        predicted[row * (rowBytes + 1) + 1 + column] = (data[at] ?? 0) - above;
      }
    }
    const expected = renderMesh({ dictionary: meshDictionary(4), data: TRIANGLES });
    const result = renderMesh({
      dictionary: meshDictionary(4, {
        ...FLATE,
        DecodeParms: `<< /Predictor 12 /Columns ${rowBytes} >>`,
      }),
      data: deflateSync(predicted),
    });
    expect(result.problems).toEqual([]);
    expect(rgbAt(result.surface, 30, 30)).not.toEqual([255, 255, 255]);
    expect(result.surface.pixels).toEqual(expected.surface.pixels);
  });

  test('unas filas más anchas que el tope cuestan solo esa malla', () => {
    const result = renderMesh({
      dictionary: meshDictionary(5, { ...FLATE, VerticesPerRow: '2000000' }),
      data: deflateSync(new Uint8Array(17 * 1024 * 1024)),
      content: '/Sh1 sh 1 0 0 rg 0 0 20 20 re f',
    });
    expect(result.problems.join(' ')).toContain('filas');
    expect(rgbAt(result.surface, 10, 10)).toEqual([255, 0, 0]);
  });

  test('unos parches truncados dibujan los enteros y lo anotan', () => {
    const whole = patch(0, rectangleBoundary(10, 10, 27), UV_COLORS);
    const tiny = patch(0, rectangleBoundary(1, 1, 0), UV_COLORS);
    const data = packRecords([whole, ...Array.from({ length: ABOVE_PATCH_LIMIT }, () => tiny)]);
    const result = renderMesh({
      dictionary: meshDictionary(6, FLATE),
      data: deflateSync(data.subarray(0, data.length - 5)),
    });
    expect(result.problems.join(' ')).toContain('truncad');
    expect(rgbAt(result.surface, 30, 30)).not.toEqual([255, 255, 255]);
  });

  test('como patrón y como operador sh dan el mismo color', () => {
    const data = deflateSync(freeFormPadded(TRIANGLES));
    const dictionary = meshDictionary(4, FLATE);
    const direct = renderMesh({ dictionary, data });
    const pattern = renderMesh({
      dictionary,
      data,
      resources: '<< /Pattern << /P1 << /PatternType 2 /Shading 10 0 R >> >> >>',
      content: '/Pattern cs /P1 scn 0 0 100 100 re f',
    });
    expect(pattern.problems).toEqual([]);
    expect(pattern.surface.pixels).toEqual(direct.surface.pixels);
  });

  test('una matriz singular cuesta solo esa malla', () => {
    const result = renderMesh({
      dictionary: meshDictionary(4, FLATE),
      data: deflateSync(freeFormPadded(TRIANGLES)),
      content: 'q 0 0 0 0 0 0 cm /Sh1 sh Q 1 0 0 rg 0 0 20 20 re f',
    });
    expect(result.problemCount).toBe(1);
    expect(rgbAt(result.surface, 10, 10)).toEqual([255, 0, 0]);
  });
});

const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-mesh-'));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function residentBytesFor(vertices: number): number {
  const data = deflateSync(
    joined([TRIANGLES, repeated(packRecords([vertex(0, [1, 1], [0, 0, 0])]), vertices)]),
  );
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [
        3,
        '<< /Type /Page /MediaBox [0 0 100 100] /Resources << /Shading << /Sh1 5 0 R >> >> /Contents 4 0 R >>',
      ],
      [4, { dictionary: '', data: new TextEncoder().encode('/Sh1 sh') }],
      [5, { dictionary: meshDictionary(4, FLATE), data }],
    ]),
    '/Root 1 0 R',
  );
  const run = runEngine({
    directory,
    name: `mesh-${vertices}`,
    bytes,
    longSide: 100,
    page: 1,
    maxSeconds: 50,
  });
  expect(run.exitCode).toBe(0);
  expect(run.stderr).toBe('');
  const image = readFileSync(join(directory, `mesh-${vertices}_p1.ppm`));
  const pixels = image.subarray(image.length - 100 * 100 * 3);
  expect([...pixels.subarray((70 * 100 + 30) * 3, (70 * 100 + 30) * 3 + 3)]).not.toEqual([
    255, 255, 255,
  ]);
  return run.residentBytes;
}

test(
  'la memoria no crece con el número de triángulos',
  () => {
    const fewer = residentBytesFor(3_000_000);
    const more = residentBytesFor(15_000_003);
    expect(more - fewer).toBeLessThan(64 * MEBIBYTE);
  },
  SLOW_TEST_MILLISECONDS,
);
