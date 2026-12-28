import { describe, expect, mock, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  ABORT_SLOT,
  FINISHED_SLOT,
  type PageJob,
  REPORT_BYTES,
  STARTED_SLOT,
  STATUS_BYTES,
} from '../src/render/page-job.ts';
import { type OpenOptions, openDocument } from '../src/render/open-document.ts';
import { shareDrawing } from '../src/render/shared-drawing.ts';
import { planWorkers, residentCeiling } from '../src/render/worker-plan.ts';
import { bandedRows, compressed, imagePdf } from './huge-image-fixtures.ts';
import { ALL_FEATURES_PDF, heavyPdf } from './parallel-fixtures.ts';

const SIDE = 331;
const CORES = availableParallelism();
const TEAM = Math.min(3, CORES - 1);
const NEEDS_CORES = CORES < 3;
const MEBIBYTE = 1024 * 1024;
const GIBIBYTE = 1024 * MEBIBYTE;
const WORKER_BYTES = 256 * MEBIBYTE;
const SURFACE_BYTES = 4 * MEBIBYTE;
const ROOMY = {
  cores: 10,
  residentBytes: 400 * MEBIBYTE,
  ceilingBytes: 4 * GIBIBYTE,
  surfaceBytes: SURFACE_BYTES,
};
const ALONE: OpenOptions = { parallel: false };
const SHARED: OpenOptions = {
  parallel: {
    startAfterMilliseconds: 0,
    maxWorkers: 3,
    maxResidentBytes: Number.POSITIVE_INFINITY,
    startTimeoutMilliseconds: 20_000,
  },
};

function render(bytes: Uint8Array, options: OpenOptions, side = SIDE) {
  return openDocument(bytes, options).renderPage(0, side);
}

function firstDifference(left: Uint8ClampedArray, right: Uint8ClampedArray): number {
  if (left.length !== right.length) return 0;
  return left.findIndex((value, index) => value !== right[index]);
}

describe('dibujo repartido entre varios núcleos', () => {
  test.skipIf(NEEDS_CORES)('dibuja byte a byte lo mismo que un solo núcleo', () => {
    const alone = render(ALL_FEATURES_PDF, ALONE);
    const shared = render(ALL_FEATURES_PDF, SHARED);

    expect(shared.workers).toBe(TEAM);
    expect(alone.workers).toBe(0);
    expect(shared.problems).toEqual(alone.problems);
    expect(shared.completion).toEqual(alone.completion);
    expect(firstDifference(shared.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test('no arranca workers hasta que la página lleva 3 segundos', () => {
    let now = 1000;
    const clock = spyOn(performance, 'now').mockImplementation(() => now);
    const remainingMilliseconds = mock(() => 0);
    const shared = shareDrawing(
      {
        bytes: ALL_FEATURES_PDF,
        pageIndex: 0,
        longSidePixels: SIDE,
        width: SIDE,
        height: SIDE,
        documentLimits: {},
        pageLimits: {},
        remainingMilliseconds,
        redecodedBytes: () => 0,
      },
      {},
    );

    try {
      now = 3999;
      shared.takeOver();
      expect(remainingMilliseconds).not.toHaveBeenCalled();
      now = 4000;
      shared.takeOver();
      expect(remainingMilliseconds).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  test.each([
    [16, 8],
    [10, 8],
    [6, 5],
    [3, 2],
    [2, 0],
  ])('con %d núcleos arranca %d workers', (cores, expected) => {
    expect(planWorkers({ ...ROOMY, cores })).toBe(expected);
  });

  test('no pasa de los núcleos menos uno aunque se pidan más workers', () => {
    expect(planWorkers({ ...ROOMY, cores: 4, wanted: 8 })).toBe(3);
    expect(planWorkers({ ...ROOMY, wanted: 6 })).toBe(6);
  });

  test.each([
    [5, 5],
    [2, 2],
    [1, 0],
    [0, 0],
  ])('con memoria para %d workers arranca %d', (room, expected) => {
    const ceilingBytes = ROOMY.residentBytes + room * (WORKER_BYTES + SURFACE_BYTES);

    expect(planWorkers({ ...ROOMY, ceilingBytes })).toBe(expected);
  });

  test('el tope de memoria es un cuarto de la del equipo, hasta 4 GiB', () => {
    expect(residentCeiling(8 * GIBIBYTE)).toBe(2 * GIBIBYTE);
    expect(residentCeiling(16 * GIBIBYTE)).toBe(4 * GIBIBYTE);
    expect(residentCeiling(64 * GIBIBYTE)).toBe(4 * GIBIBYTE);
  });

  test('no reparte una página con una imagen que cada worker tendría que descomprimir', () => {
    const data = compressed(bandedRows(17_000, 16_000, [40, 200]));
    const bytes = imagePdf({
      dictionary:
        '/Width 17000 /Height 16000 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',
      data,
    });

    const result = render(bytes, {
      parallel: { startAfterMilliseconds: 50, maxResidentBytes: Number.POSITIVE_INFINITY },
    });

    expect(result.workers).toBe(0);
  }, 60_000);

  test('una página corta no arranca workers', () => {
    expect(render(ALL_FEATURES_PDF, {}).workers).toBe(0);
  });

  test.each([
    ['no existe', new URL('./no-existe.ts', import.meta.url).href],
    ['falla al arrancar', new URL('./parallel-broken-worker.ts', import.meta.url).href],
  ])('termina la página con un núcleo si el worker %s', (_name, workerSpecifier) => {
    const alone = render(ALL_FEATURES_PDF, ALONE);
    const broken = render(ALL_FEATURES_PDF, {
      parallel: {
        startAfterMilliseconds: 0,
        workerSpecifier,
        startTimeoutMilliseconds: 500,
        maxResidentBytes: Number.POSITIVE_INFINITY,
      },
    });

    expect(broken.workers).toBe(0);
    expect(firstDifference(broken.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test('no espera a un worker que nunca responde', () => {
    const alone = render(ALL_FEATURES_PDF, ALONE);
    const started = performance.now();
    const silent = render(ALL_FEATURES_PDF, {
      parallel: {
        startAfterMilliseconds: 0,
        workerSpecifier: new URL('./parallel-silent-worker.ts', import.meta.url).href,
        maxResidentBytes: Number.POSITIVE_INFINITY,
      },
    });

    expect(performance.now() - started).toBeLessThan(5000);
    expect(silent.workers).toBe(0);
    expect(firstDifference(silent.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test('respeta el plazo de la página para el conjunto', () => {
    const started = performance.now();
    const result = render(heavyPdf(4000), { ...SHARED, page: { maxMilliseconds: 150 } }, 1000);

    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'time' });
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test('reparte también a mitad de la página y dibuja lo mismo', () => {
    const bytes = heavyPdf(150);
    const alone = render(bytes, ALONE, 700);
    const raced = render(bytes, { parallel: { startAfterMilliseconds: 0 } }, 700);

    expect(firstDifference(raced.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test.skipIf(NEEDS_CORES)('entrega lo que dibujan los workers cuando se agota el plazo', () => {
    const result = render(
      heavyPdf(8000),
      {
        parallel: { startAfterMilliseconds: 0, maxResidentBytes: Number.POSITIVE_INFINITY },
        page: { maxMilliseconds: 1500 },
      },
      1000,
    );

    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'time' });
    expect(result.workers).toBeGreaterThan(0);
  });

  test('deja de esperar a un worker que arranca y enmudece', () => {
    const alone = render(ALL_FEATURES_PDF, ALONE);
    const stalled = render(ALL_FEATURES_PDF, {
      parallel: {
        startAfterMilliseconds: 0,
        workerSpecifier: new URL('./parallel-stalled-worker.ts', import.meta.url).href,
        maxResidentBytes: Number.POSITIVE_INFINITY,
        stallTimeoutMilliseconds: 300,
      },
    });

    expect(stalled.workers).toBe(0);
    expect(firstDifference(stalled.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test('no abandona su dibujo si los workers no dejan un resultado legible', () => {
    const bytes = heavyPdf(150);
    const alone = render(bytes, ALONE, 700);
    const mute = render(
      bytes,
      {
        parallel: {
          startAfterMilliseconds: 0,
          workerSpecifier: new URL('./parallel-mute-worker.ts', import.meta.url).href,
          maxResidentBytes: Number.POSITIVE_INFINITY,
        },
      },
      700,
    );

    expect(mute.completion).toEqual({ kind: 'complete' });
    expect(firstDifference(mute.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test.skipIf(NEEDS_CORES)('no devuelve la página hasta que los workers dejan de dibujar', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-'));
    const marker = join(directory, 'fuera');
    process.env.TARTESOPDF_LINGERING_MARKER = marker;
    try {
      render(ALL_FEATURES_PDF, {
        parallel: {
          startAfterMilliseconds: 0,
          maxWorkers: 2,
          maxResidentBytes: Number.POSITIVE_INFINITY,
          workerSpecifier: new URL('./parallel-lingering-worker.ts', import.meta.url).href,
          startTimeoutMilliseconds: 20_000,
          shutdownTimeoutMilliseconds: 5000,
        },
      });

      expect(existsSync(`${marker}-1`)).toBe(true);
    } finally {
      delete process.env.TARTESOPDF_LINGERING_MARKER;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('un worker que no contesta deja de gastar CPU', () => {
    render(ALL_FEATURES_PDF, {
      parallel: {
        startAfterMilliseconds: 0,
        workerSpecifier: new URL('./parallel-spinning-worker.ts', import.meta.url).href,
        maxResidentBytes: Number.POSITIVE_INFINITY,
        stallTimeoutMilliseconds: 300,
      },
    });
    const pause = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    Atomics.wait(pause, 0, 0, 100);
    const before = process.cpuUsage();
    Atomics.wait(pause, 0, 0, 300);
    const spent = process.cpuUsage(before);

    expect((spent.user + spent.system) / 1000).toBeLessThan(150);
  });

  test('un worker al que se le pide parar abandona el dibujo', async () => {
    const side = 1000;
    const status = new SharedArrayBuffer(STATUS_BYTES);
    const pixels = new SharedArrayBuffer(side * side * 4);
    const job: PageJob = {
      bytes: heavyPdf(8000),
      pageIndex: 0,
      longSidePixels: side,
      documentLimits: {},
      pageLimits: {},
      stripeIndex: 0,
      stripeCount: 1,
      status,
      pixels,
      report: new SharedArrayBuffer(REPORT_BYTES),
    };
    const slots = new Int32Array(status);
    const worker = new Worker(new URL('../src/render/page-worker.ts', import.meta.url), {
      workerData: job,
    });
    try {
      while (Atomics.load(slots, STARTED_SLOT) === 0) await Bun.sleep(1);
      Atomics.store(slots, ABORT_SLOT, 1);
      while (Atomics.load(slots, FINISHED_SLOT) === 0) await Bun.sleep(1);

      expect(new Uint8Array(pixels).some((value) => value !== 0)).toBe(false);
    } finally {
      await worker.terminate();
    }
  }, 20_000);

  test('el proceso termina aunque queden workers arrancando', async () => {
    const script = resolve(import.meta.dir, 'parallel-exit-probe.ts');
    const child = Bun.spawn([process.execPath, script], { stdout: 'pipe' });
    const timer = setTimeout(() => child.kill(), 10_000);
    const code = await child.exited;
    clearTimeout(timer);

    expect(code).toBe(0);
    expect(await new Response(child.stdout).text()).toBe('dibujada\n');
  }, 15_000);
});
