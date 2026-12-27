import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDocument } from '../src/render/open-document.ts';
import type { RenderPageResult } from '../src/render/render-page.ts';
import { bandedRows, compressed, imagePdf } from './huge-image-fixtures.ts';

const MAIN = join(import.meta.dir, '../src/cli/main.ts');
const PROBE = join(import.meta.dir, 'peak-memory-probe.ts');
const SLOW_TEST_MILLISECONDS = 60_000;
const MAX_GROWTH_BYTES = 96 * 1024 * 1024;
const MAX_RESIDENT_BYTES = 512 * 1024 * 1024;
const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-huge-'));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function render(bytes: Uint8Array, side = 100): RenderPageResult {
  return openDocument(bytes).renderPage(0, side);
}

function redAt({ surface }: RenderPageResult, x: number, y: number): number {
  return surface.pixels[(y * surface.width + x) * 4] ?? -1;
}

const GRAY = '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode';
const WIDE = 17_000;
const TALL = 16_000;

describe('imagen de más de 256 MB descomprimidos', () => {
  test(
    'se dibuja reducida con sus colores',
    () => {
      const data = compressed(bandedRows(WIDE, TALL, [40, 200]));

      const result = render(
        imagePdf({ dictionary: `/Width ${WIDE} /Height ${TALL} ${GRAY}`, data }),
      );

      expect(result.problems).toEqual([]);
      expect(redAt(result, 50, 25)).toBe(40);
      expect(redAt(result, 50, 75)).toBe(200);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test(
    'truncada, muestra lo que hay y lo avisa',
    () => {
      const data = compressed(bandedRows(WIDE, TALL, [40, 40]).subarray(0, WIDE * (TALL / 2)));

      const result = render(
        imagePdf({ dictionary: `/Width ${WIDE} /Height ${TALL} ${GRAY}`, data }),
      );

      expect(result.problems.join(' ')).toContain('truncado');
      expect(redAt(result, 50, 25)).toBe(40);
      expect(redAt(result, 50, 75)).toBe(255);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test(
    'girada, se reduce y queda girada',
    () => {
      const data = compressed(bandedRows(WIDE, TALL, [40, 200]));

      const result = render(
        imagePdf({
          dictionary: `/Width ${WIDE} /Height ${TALL} ${GRAY}`,
          data,
          content: '0 100 -100 0 100 0 cm /Im Do',
        }),
      );

      expect(result.problems).toEqual([]);
      expect(redAt(result, 25, 50)).toBe(40);
      expect(redAt(result, 75, 50)).toBe(200);
    },
    SLOW_TEST_MILLISECONDS,
  );

  test(
    'muy ampliada, se reduce hasta caber en memoria',
    () => {
      const result = render(
        imagePdf({
          dictionary: `/Width 65535 /Height 65535 ${GRAY}`,
          data: compressed(new Uint8Array(0)),
          content: '655350 0 0 655350 0 -655250 cm /Im Do',
        }),
      );

      expect(result.problems.join(' ')).toContain('truncado');
    },
    SLOW_TEST_MILLISECONDS,
  );

  test('que pide más de lo que admite el tope de streaming no se descomprime', () => {
    const result = render(
      imagePdf({
        dictionary:
          '/Width 65535 /Height 65535 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode',
        data: compressed(new Uint8Array(1024)),
      }),
    );

    expect(result.problemCount).toBeGreaterThan(0);
    expect(redAt(result, 50, 50)).toBe(255);
  });
});

test(
  'una matriz casi singular se reduce hasta que se puede dibujar, sin repetirse',
  () => {
    const result = render(
      imagePdf({
        dictionary: '/Width 400 /Height 400 /ColorSpace /DeviceGray /BitsPerComponent 8',
        data: new Uint8Array(400 * 400),
        content: '4000 4000 4000 4000.01 0 0 cm /Im Do 1 0 0 rg 0 0 10 10 re f',
      }),
    );

    expect(result.completion.kind).toBe('complete');
  },
  SLOW_TEST_MILLISECONDS,
);

test(
  'una imagen CalGray de 16 bits que no cabe se dibuja por filas',
  () => {
    const side = 12_000;
    const data = compressed(bandedRows(side * 2, side, [0, 0xff]));

    const result = render(
      imagePdf({
        dictionary: `/Width ${side} /Height ${side} /ColorSpace [/CalGray << /WhitePoint [0.9505 1 1.089] >>] /BitsPerComponent 16 /Filter /FlateDecode`,
        data,
      }),
    );

    expect(result.problems).toEqual([]);
    expect(redAt(result, 50, 25)).toBe(0);
    expect(redAt(result, 50, 75)).toBe(255);
  },
  SLOW_TEST_MILLISECONDS,
);

test(
  'un A0 de un bit a 600 ppp se dibuja a 8000 px',
  () => {
    const width = 19_866;
    const height = 28_087;
    const data = compressed(bandedRows(Math.ceil(width / 8), height, [0, 0xff]));

    const result = render(
      imagePdf({
        dictionary: `/Width ${width} /Height ${height} /ImageMask true /Filter /FlateDecode`,
        data,
      }),
      8000,
    );

    expect(result.problems).toEqual([]);
    expect(redAt(result, 4000, 2000)).toBe(0);
    expect(redAt(result, 4000, 6000)).toBe(255);
  },
  SLOW_TEST_MILLISECONDS,
);

const PROBE_WIDTH = 65_535;
const CROSSING_ROW = Math.floor(2 ** 31 / PROBE_WIDTH);

function crossingBands(height: number): Uint8Array {
  const rowBytes = Math.ceil(PROBE_WIDTH / 8);
  const data = new Uint8Array(rowBytes * height);
  const after = CROSSING_ROW + Math.floor((height - CROSSING_ROW) / 2);
  data.fill(0xff, rowBytes * Math.floor(CROSSING_ROW / 2), rowBytes * CROSSING_ROW);
  data.fill(0xff, rowBytes * after);
  return data;
}

function readGray(prefix: string): (y: number) => number {
  const bytes = readFileSync(`${prefix}_p1.ppm`);
  const [magic, size] = bytes.subarray(0, 32).toString('latin1').split('\n');
  expect([magic, size]).toEqual(['P6', '100 100']);
  const pixels = bytes.subarray(bytes.length - 100 * 100 * 3);
  return (y) => pixels[(y * 100 + 50) * 3] ?? -1;
}

function peakMemory(height: number) {
  const file = join(directory, `${height}.pdf`);
  const output = join(directory, `${height}`);
  writeFileSync(
    file,
    imagePdf({
      dictionary: `/Width ${PROBE_WIDTH} /Height ${height} /ImageMask true /Filter /FlateDecode`,
      data: compressed(crossingBands(height)),
    }),
  );
  const peakFile = join(directory, `${height}.peak`);
  const child = Bun.spawnSync({
    cmd: [process.execPath, '--preload', PROBE, MAIN, file, '100', output, '1'],
    env: { ...process.env, PEAK_MEMORY_FILE: peakFile },
  });
  expect(child.exitCode).toBe(0);
  const bytes =
    process.platform === 'linux'
      ? Number.parseInt(readFileSync(peakFile, 'latin1'), 10) * 1024
      : (child.resourceUsage?.maxRSS ?? Number.POSITIVE_INFINITY);
  return { bytes, stderr: child.stderr.toString(), gray: readGray(output) };
}

test(
  'una imagen de más de 2^31 píxeles se dibuja entera sin que la memoria crezca con su altura',
  () => {
    const short = peakMemory(40_000);
    const tall = peakMemory(65_535);

    expect(PROBE_WIDTH * 40_000).toBeGreaterThan(2 ** 31);
    expect(short.stderr).toBe('');
    expect(tall.stderr).toBe('');
    expect([20, 60, 86, 95].map(short.gray)).toEqual([0, 255, 0, 255]);
    expect([12, 37, 62, 87].map(tall.gray)).toEqual([0, 255, 0, 255]);
    expect(tall.bytes - short.bytes).toBeLessThan(MAX_GROWTH_BYTES);
    expect(tall.bytes).toBeLessThan(MAX_RESIDENT_BYTES);
  },
  SLOW_TEST_MILLISECONDS,
);
