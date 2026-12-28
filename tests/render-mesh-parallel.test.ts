import { describe, expect, test } from 'bun:test';
import { availableParallelism } from 'node:os';
import { deflateSync } from 'node:zlib';
import { PageBudget } from '../src/cos/budget.ts';
import { CosDocument } from '../src/cos/document.ts';
import { findStreamBytes } from '../src/cos/stream-bytes.ts';
import { type OpenOptions, openDocument } from '../src/render/open-document.ts';
import { meshDictionary, packRecords, patch, rectangleBoundary } from './mesh-fixtures.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const CORES = availableParallelism();
const TEAM = Math.min(3, CORES - 1);
const NEEDS_CORES = CORES < 3;
const SIDE = 331;
const LATTICE_SIDE = 521;
const PATCHES = (1 << 14) + 1;
const SLOW_TEST_MILLISECONDS = 60_000;

const ALONE: OpenOptions = { parallel: false };
const SHARED: OpenOptions = {
  parallel: {
    startAfterMilliseconds: 0,
    maxWorkers: 3,
    startTimeoutMilliseconds: 20_000,
  },
};

const encoder = new TextEncoder();

function lattice(): Uint8Array {
  const data = new Uint8Array(LATTICE_SIDE * LATTICE_SIDE * 7);
  const view = new DataView(data.buffer);
  for (let row = 0; row < LATTICE_SIDE; row++) {
    for (let column = 0; column < LATTICE_SIDE; column++) {
      const offset = (row * LATTICE_SIDE + column) * 7;
      const fold = (row % 40 < 20 ? row % 20 : 20 - (row % 20)) * 900;
      view.setUint16(offset, Math.round((column * 60000) / (LATTICE_SIDE - 1)) + (row % 7) * 300);
      view.setUint16(offset + 2, Math.round((row * 45000) / (LATTICE_SIDE - 1)) + fold);
      data.set([column % 256, row % 256, (row + column) % 256], offset + 4);
    }
  }
  return data;
}

function patches(): Uint8Array {
  const colors = [
    [0, 0, 0],
    [255, 0, 0],
    [255, 255, 0],
    [0, 255, 0],
  ];
  const tiny = patch(0, rectangleBoundary(1, 1, 0), colors);
  const wide = patch(0, rectangleBoundary(20, 20, 60), colors);
  return packRecords([wide, ...Array.from({ length: PATCHES - 1 }, () => tiny)]);
}

function page(): Uint8Array {
  const resources =
    '<< /Shading << /L 10 0 R /P 11 0 R >> /XObject << /F 13 0 R >> /ExtGState << /G << /ca 0.6 /BM /Multiply /SMask << /S /Luminosity /G 12 0 R >> >> >> /Pattern << /M << /PatternType 2 /Shading 10 0 R >> >> >>';
  const content =
    '.3 .5 .7 rg 0 0 255 255 re f /L sh q /G gs /P sh Q /Pattern cs /M scn 40 40 90 170 re f /F Do';
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, `<< /Type /Page /MediaBox [0 0 255 255] /Resources ${resources} /Contents 4 0 R >>`],
      [4, { dictionary: '', data: encoder.encode(content) }],
      [
        10,
        {
          dictionary: meshDictionary(5, {
            BitsPerCoordinate: '16',
            VerticesPerRow: String(LATTICE_SIDE),
            Filter: '/FlateDecode',
            Decode: '[0 280 0 280 0 1 0 1 0 1]',
          }),
          data: deflateSync(lattice()),
        },
      ],
      [
        11,
        { dictionary: meshDictionary(6, { Filter: '/FlateDecode' }), data: deflateSync(patches()) },
      ],
      [
        13,
        {
          dictionary:
            '/Type /XObject /Subtype /Form /BBox [130 23 240 119] /Group << /S /Transparency /CS /DeviceRGB >> /Resources << /Shading << /L 10 0 R >> >>',
          data: encoder.encode('/L sh'),
        },
      ],
      [
        12,
        {
          dictionary:
            '/Type /XObject /Subtype /Form /BBox [0 0 255 255] /Group << /S /Transparency /CS /DeviceRGB >> /Resources << /Shading << /L 10 0 R >> >>',
          data: encoder.encode('/L sh'),
        },
      ],
    ]),
    '/Root 1 0 R',
  );
}

function streamed(data: Uint8Array) {
  const document = CosDocument.open(
    buildClassicPdf(
      new Map<number, PdfFixture>([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
        [3, { dictionary: '/Filter /FlateDecode', data }],
      ]),
      '/Root 1 0 R',
    ),
  );
  const stream = document.resolve({ kind: 'reference', objectNumber: 3, generation: 0 });
  if (stream === null || typeof stream !== 'object' || stream.kind !== 'stream') {
    throw new Error('El objeto 3 no es un stream');
  }
  return { document, stream };
}

describe('mallas grandes repartidas entre varios núcleos', () => {
  test.skipIf(NEEDS_CORES)(
    'dibujan byte a byte lo mismo que con un solo núcleo',
    () => {
      const bytes = page();
      const alone = openDocument(bytes, ALONE).renderPage(0, SIDE);
      const shared = openDocument(bytes, SHARED).renderPage(0, SIDE);

      expect(alone.problems).toEqual([]);
      expect(shared.workers).toBe(TEAM);
      expect(shared.problems).toEqual(alone.problems);
      expect(shared.surface.pixels).toEqual(alone.surface.pixels);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test('cuentan lo que cada núcleo volvería a descomprimir', () => {
    const data = deflateSync(lattice());
    const { document, stream } = streamed(data);
    const budget = new PageBudget();

    document.withPageBudget(budget, () => {
      const bytes = findStreamBytes(document, stream)?.();
      expect(budget.redecodedBytes).toBe(data.length);
      const chunk = new Uint8Array(1 << 20);
      let total = 0;
      for (let length = bytes?.read(chunk) ?? 0; length > 0; length = bytes?.read(chunk) ?? 0) {
        total += length;
      }
      bytes?.close();
      expect(total).toBeGreaterThan(data.length);
      expect(budget.redecodedBytes).toBe(total);
    });
  });

  test('lo descomprimido ya está contado cuando el presupuesto avisa al observador', () => {
    const { document, stream } = streamed(deflateSync(new Uint8Array(8 << 20)));
    const budget = new PageBudget();
    let counted = 0;
    budget.watch(() => {
      counted = budget.redecodedBytes;
      return false;
    });

    document.withPageBudget(budget, () => {
      const bytes = findStreamBytes(document, stream)?.();
      const chunk = new Uint8Array(1 << 20);
      expect(bytes?.read(chunk)).toBe(chunk.length);
      expect(counted).toBe(chunk.length);
      bytes?.close();
    });
  });
});
