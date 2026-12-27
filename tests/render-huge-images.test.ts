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

function peakMemory(height: number): { readonly bytes: number; readonly stderr: string } {
  const width = 65_535;
  const data = compressed(new Uint8Array(Math.ceil(width / 8) * height));
  const file = join(directory, `${height}.pdf`);
  writeFileSync(
    file,
    imagePdf({
      dictionary: `/Width ${width} /Height ${height} /ImageMask true /Filter /FlateDecode`,
      data,
    }),
  );
  const peakFile = join(directory, `${height}.peak`);
  const child = Bun.spawnSync({
    cmd: [
      process.execPath,
      '--preload',
      PROBE,
      MAIN,
      file,
      '100',
      join(directory, `${height}`),
      '1',
    ],
    env: { ...process.env, PEAK_MEMORY_FILE: peakFile },
  });
  expect(child.exitCode).toBe(0);
  const bytes =
    process.platform === 'linux'
      ? Number.parseInt(readFileSync(peakFile, 'latin1'), 10) * 1024
      : (child.resourceUsage?.maxRSS ?? Number.POSITIVE_INFINITY);
  return { bytes, stderr: child.stderr.toString() };
}

test(
  'la memoria de una imagen de más de 2^31 píxeles no crece con su altura',
  () => {
    const short = peakMemory(33_000);
    const tall = peakMemory(65_535);

    expect(65_535 * 33_000).toBeGreaterThan(2 ** 31);
    expect(short.stderr).toBe('');
    expect(tall.stderr).toBe('');
    expect(tall.bytes - short.bytes).toBeLessThan(MAX_GROWTH_BYTES);
    expect(tall.bytes).toBeLessThan(MAX_RESIDENT_BYTES);
  },
  SLOW_TEST_MILLISECONDS,
);
