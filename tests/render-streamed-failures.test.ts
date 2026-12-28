import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transferImage } from '../src/content/transfer.ts';
import { openDocument } from '../src/render/open-document.ts';
import { bandedRows, compressed, imagePdf } from './huge-image-fixtures.ts';
import { neverStartingThreads } from './inflate-thread-fixtures.ts';
import { profileStream, rgbProfile } from './icc-builder.ts';

const SIDE = 10_000;
const WORK_THAT_RUNS_OUT_PREPARING_THE_PROFILE = SIDE * SIDE * 4 + 70_000;
const DRAW = '100 0 0 100 0 0 cm /Im Do';
const SQUARE = `q ${DRAW} Q 1 0 0 rg 0 90 10 10 re f`;
const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-failures-'));
const RealWorker = globalThis.Worker;

afterEach(() => {
  globalThis.Worker = RealWorker;
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function grayImage(): Uint8Array {
  return imagePdf({
    dictionary: `/Width 17000 /Height 16000 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
    data: compressed(new Uint8Array(17_000 * 16_000)),
    content: SQUARE,
  });
}

function expectOnlyTheImageLost(problem: string): void {
  const result = openDocument(grayImage(), { parallel: false }).renderPage(0, 100);

  expect(result.problems.join(' ')).toContain(problem);
  expect(result.completion.kind).toBe('complete');
  expect([...result.surface.pixels.subarray(5 * 100 * 4 + 20, 5 * 100 * 4 + 23)]).toEqual([
    255, 0, 0,
  ]);
}

describe('fallos del hilo de descompresión', () => {
  test('si no se puede crear, cuesta la imagen y no la página', () => {
    globalThis.Worker = class extends RealWorker {
      constructor(url: string | URL) {
        super(url);
        this.terminate();
        throw new Error('sin hilos');
      }
    };

    expectOnlyTheImageLost('hilo de descompresión');
  });

  test('si falla por dentro, se sabe sin esperar el plazo de bloqueo', () => {
    const prelude = join(directory, 'sin-zlib.js');
    writeFileSync(
      prelude,
      `const load = process.getBuiltinModule.bind(process);
process.getBuiltinModule = (name) => {
  if (name === 'node:zlib') throw new Error('sin zlib');
  return load(name);
};`,
    );
    globalThis.Worker = class extends RealWorker {
      constructor(url: string | URL) {
        super(url, { preload: prelude });
      }
    };
    const start = performance.now();

    expectOnlyTheImageLost('ha fallado');
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  test('si no responde, la imagen se dibuja igual', () => {
    neverStartingThreads();
    const bytes = imagePdf({
      dictionary: `/Width 17000 /Height 16000 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
      data: compressed(bandedRows(17_000, 16_000, [0, 85, 170, 255])),
    });

    const result = openDocument(bytes).renderPage(0, 100);

    expect(result.problems).toEqual([]);
    expect([10, 35, 60, 85].map((row) => result.surface.pixels[(row * 100 + 50) * 4])).toEqual([
      0, 85, 170, 255,
    ]);
  }, 30_000);
});

test('agotar el presupuesto al preparar un perfil ICC no deja el proceso colgado', () => {
  const file = join(directory, 'icc.pdf');
  writeFileSync(
    file,
    imagePdf({
      dictionary: `/Width ${SIDE} /Height ${SIDE} /ColorSpace [/ICCBased 6 0 R] /BitsPerComponent 8 /Filter /FlateDecode`,
      data: compressed(new Uint8Array(SIDE * SIDE * 3)),
      extra: [[6, profileStream(rgbProfile(), 3)]],
    }),
  );
  const script = join(directory, 'icc.ts');
  const entry = join(import.meta.dir, '../src/render/open-document.ts');
  writeFileSync(
    script,
    `import { readFileSync } from 'node:fs';
import { openDocument } from '${entry}';
let running = 0;
globalThis.Worker = class extends Worker {
  constructor(url) {
    super(url);
    running += 1;
  }
  terminate() {
    running -= 1;
    super.terminate();
  }
};
const page = { maxWork: ${WORK_THAT_RUNS_OUT_PREPARING_THE_PROFILE} };
const result = openDocument(readFileSync('${file}'), { page }).renderPage(0, 100);
process.stdout.write(result.completion.kind + ' ' + running);`,
  );

  const child = Bun.spawnSync({ cmd: [process.execPath, script], timeout: 15_000 });

  expect(child.stdout.toString()).toBe('partial 0');
  expect(child.exitCode).toBe(0);
}, 30_000);

test('una transferencia deja cerrar las filas de la imagen que envuelve', () => {
  let closed = 0;
  const image = {
    width: 1,
    height: 1,
    format: 'rgb' as const,
    rows: () => ({
      next: () => ({ done: true as const, value: undefined }),
      return: () => {
        closed += 1;
        return { done: true as const, value: undefined };
      },
    }),
  };

  transferImage(new Uint8Array(768), image).rows().return?.();

  expect(closed).toBe(1);
});
