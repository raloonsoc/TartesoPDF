import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildCorpus } from '../cold/corpus.ts';
import { bandedRows, compressed, imagePdf } from '../huge-image-fixtures.ts';
import { heavyPdf } from '../parallel-fixtures.ts';
import { buildTextPdf } from '../text-fixtures.ts';

const ROOT = resolve(import.meta.dir, '../..');
const SOURCE = [process.execPath, join(ROOT, 'src/cli/main.ts')];
const BINARY = [join(ROOT, 'dist/tartesopdf')];
const LONG_SIDE = 200;
const RUN_LIMIT_MILLISECONDS = 30_000;
const TEST_LIMIT_MILLISECONDS = 60_000;
const COMPARED_DOCUMENTS = ['texto', 'vectorial', 'escaneo'];
const HUGE_WIDTH = 17_000;
const HUGE_HEIGHT = 16_000;
const HUGE_GRAYS = [40, 200];
const RGB_CHANNELS = 3;
const MIN_PARALLEL_CORES = 3;
const PROBE_SHAPES = 60;
const PARALLEL_PROBE = `
import { readFileSync, writeSync } from 'node:fs';
import { openDocument } from './render/open-document.ts';

const bytes = readFileSync(process.argv[2] ?? '');
const alone = openDocument(bytes, { parallel: false }).renderPage(0, 500);
const shared = openDocument(bytes, {
  parallel: { startAfterMilliseconds: 0, startTimeoutMilliseconds: 20_000 },
}).renderPage(0, 500);
const same = Buffer.from(alone.surface.pixels).equals(Buffer.from(shared.surface.pixels));
writeSync(1, shared.workers > 1 && same ? 'repartida e idéntica\\n' : \`workers \${shared.workers}\\n\`);
`;
const MAX_HEADER_BYTES = 32;
const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-binario-'));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function draw(command: readonly string[], name: string, bytes: Uint8Array, label: string) {
  const file = join(directory, `${name}.pdf`);
  const prefix = join(directory, `${name}-${label}`);
  writeFileSync(file, bytes);
  const child = Bun.spawnSync({
    cmd: [...command, file, String(LONG_SIDE), prefix, '1'],
    timeout: RUN_LIMIT_MILLISECONDS,
  });
  expect({ exitCode: child.exitCode, stderr: child.stderr.toString() }).toEqual({
    exitCode: 0,
    stderr: '',
  });
  return readFileSync(`${prefix}_p1.ppm`);
}

function expectWholePpm(ppm: Buffer) {
  const [header = '', width, height] =
    /^P6\n(\d+) (\d+)\n255\n/.exec(ppm.toString('latin1', 0, MAX_HEADER_BYTES)) ?? [];
  expect(Math.max(Number(width), Number(height))).toBe(LONG_SIDE);
  expect(ppm.length).toBe(header.length + Number(width) * Number(height) * RGB_CHANNELS);
}

function drawBoth(name: string, bytes: Uint8Array) {
  const source = draw(SOURCE, name, bytes, 'codigo');
  const binary = draw(BINARY, name, bytes, 'binario');
  expectWholePpm(source);
  expect(binary.equals(source)).toBe(true);
  return binary;
}

describe('binario compilado', () => {
  const documents = buildCorpus().filter(({ name }) => COMPARED_DOCUMENTS.includes(name));

  test('el conjunto conserva los documentos que se comparan', () => {
    expect(documents.map(({ name }) => name)).toEqual(COMPARED_DOCUMENTS);
  });

  test.each(documents.map(({ name, bytes }) => [name, bytes] as const))(
    'dibuja «%s» igual que el código fuente',
    (name, bytes) => {
      drawBoth(name, bytes);
    },
    TEST_LIMIT_MILLISECONDS,
  );

  test(
    'lleva dentro las sustitutas de Times',
    () => {
      const styles = ['Roman', 'Bold', 'Italic', 'BoldItalic'];
      const fonts = styles.map((style) => ({
        name: `Times-${style}`,
        programEntry: 'none' as const,
        encoding: null,
        omitWidths: true,
      }));
      const content = styles
        .map((_, index) => `BT /F${index + 1} 30 Tf 10 ${160 - index * 40} Td (Times) Tj ET`)
        .join(' ');

      drawBoth('times', buildTextPdf({ fonts, content, mediaBox: '[0 0 200 200]' }));
    },
    TEST_LIMIT_MILLISECONDS,
  );

  test(
    'dibuja con sus colores una imagen que solo cabe descomprimida por filas',
    () => {
      const data = compressed(bandedRows(HUGE_WIDTH, HUGE_HEIGHT, HUGE_GRAYS));
      const dictionary = `/Width ${HUGE_WIDTH} /Height ${HUGE_HEIGHT} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`;

      const ppm = drawBoth('gigante', imagePdf({ dictionary, data }));

      const pixels = ppm.subarray(ppm.length - LONG_SIDE * LONG_SIDE * RGB_CHANNELS);
      const grayAt = (x: number, y: number) => pixels[(y * LONG_SIDE + x) * RGB_CHANNELS];
      expect([grayAt(100, 50), grayAt(100, 150)]).toEqual(HUGE_GRAYS);
    },
    TEST_LIMIT_MILLISECONDS,
  );

  test.skipIf(availableParallelism() < MIN_PARALLEL_CORES)(
    'arranca dentro del binario el worker incluido y dibuja lo mismo',
    () => {
      const sources = join(directory, 'fuentes');
      cpSync(join(ROOT, 'src'), sources, { recursive: true });
      writeFileSync(join(sources, 'probe.ts'), PARALLEL_PROBE);
      const file = join(directory, 'repartida.pdf');
      writeFileSync(file, heavyPdf(PROBE_SHAPES));
      const probe = join(directory, 'probe');
      const build = Bun.spawnSync({
        cmd: [
          process.execPath,
          'build',
          '--compile',
          '--minify',
          '--bytecode',
          '--format=esm',
          '--outfile',
          probe,
          join(sources, 'probe.ts'),
          join(sources, 'render/page-worker.ts'),
        ],
        timeout: RUN_LIMIT_MILLISECONDS,
      });
      expect(build.exitCode).toBe(0);

      const child = Bun.spawnSync({ cmd: [probe, file], timeout: RUN_LIMIT_MILLISECONDS });

      expect(child.stderr.toString()).toBe('');
      expect(child.stdout.toString()).toBe('repartida e idéntica\n');
    },
    TEST_LIMIT_MILLISECONDS,
  );
});
