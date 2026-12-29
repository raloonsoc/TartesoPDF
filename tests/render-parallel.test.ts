import { describe, expect, mock, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  ABORT_SLOT,
  DRAWING_STATE,
  PENDING_STATE,
  type PageJob,
  REPORT_BYTES,
  stateSlot,
  statusBytes,
} from '../src/render/page-job.ts';
import { FileBytes } from '../src/cos/file-bytes.ts';
import { type OpenOptions, openDocument } from '../src/render/open-document.ts';
import { shareDrawing } from '../src/render/shared-drawing.ts';
import { planWorkers, residentCeiling } from '../src/render/worker-plan.ts';
import { bandedRows, compressed, imagePdf } from './huge-image-fixtures.ts';
import { ALL_FEATURES_PDF, heavyPdf } from './parallel-fixtures.ts';
import { buildTextPdf, EMPTY_GLYPH, SQUARE_GLYPH } from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';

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

const SHARING_LATER = {
  startAfterMilliseconds: 1000,
  maxWorkers: 3,
  maxResidentBytes: Number.POSITIVE_INFINITY,
  startTimeoutMilliseconds: 20_000,
};

function clockThatJumps(checksBefore: number) {
  let checks = 0;
  return {
    now: () => (++checks > checksBefore ? 10_000 : 0),
    jumped: () => checks > checksBefore,
    checks: () => checks,
  };
}

function checksOfWholePage(bytes: Uint8Array, side: number): number {
  const clock = clockThatJumps(Number.POSITIVE_INFINITY);
  render(bytes, { parallel: { ...SHARING_LATER, now: clock.now } }, side);
  return clock.checks();
}

function twoPagesSharingFont(program: Uint8Array): Uint8Array {
  let content = 'BT /F1 40 Tf 20 20 Td (A) Tj ET ';
  for (let index = 0; index < 60; index++) {
    content += `0.2 0.4 0.6 rg ${index} ${index * 3} m 280 ${index * 2} l 140 390 l f `;
  }
  content += 'BT /F1 40 Tf 20 320 Td (A) Tj ET';
  return buildTextPdf({
    fonts: [{ programBytes: program }],
    content,
    extraObjects: [
      [2, '<< /Type /Pages /Kids [3 0 R 5 0 R] >>'],
      [
        5,
        '<< /Type /Page /MediaBox [0 0 300 400] /Resources << /Font << /F1 100 0 R >> >> /Contents 4 0 R >>',
      ],
    ],
  });
}

function scripted(name: string) {
  return {
    startAfterMilliseconds: 0,
    maxWorkers: 2,
    maxResidentBytes: Number.POSITIVE_INFINITY,
    startTimeoutMilliseconds: 20_000,
    workerSpecifier: new URL(`./parallel-${name}-worker.ts`, import.meta.url).href,
  };
}

function withSlowFirstRead<Value>(milliseconds: number, run: () => Value): Value {
  const load = Atomics.load;
  const pause = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  let held = false;
  const spy = spyOn(Atomics, 'load').mockImplementation(((array: Int32Array, index: number) => {
    const value = load(array, index);
    if (held) return value;
    held = true;
    Atomics.wait(pause, 0, 0, milliseconds);
    return value;
  }) as typeof Atomics.load);
  try {
    return run();
  } finally {
    spy.mockRestore();
  }
}

function twoPagesWithOwnFonts(first: Uint8Array, second: Uint8Array): Uint8Array {
  return buildTextPdf({
    fonts: [{ programBytes: first }, { programBytes: second }],
    content: 'BT /F1 80 Tf 20 200 Td (AAA) Tj ET',
    extraObjects: [
      [2, '<< /Type /Pages /Kids [3 0 R 5 0 R] >>'],
      [
        5,
        '<< /Type /Page /MediaBox [0 0 300 400] /Resources << /Font << /F2 110 0 R >> >> /Contents 6 0 R >>',
      ],
      [6, { dictionary: '', data: new TextEncoder().encode('BT /F2 80 Tf 20 200 Td (AAA) Tj ET') }],
    ],
  });
}

function secondPageShared(bytes: Uint8Array, limits: OpenOptions) {
  let armed = false;
  let calls = 0;
  const document = openDocument(bytes, {
    ...limits,
    parallel: {
      ...SHARING_LATER,
      maxWorkers: 2,
      now: () => (armed && ++calls > 1 ? 10_000 : 0),
    },
  });
  document.renderPage(0, 300);
  armed = true;
  return document.renderPage(1, 300);
}

function secondPageAlone(bytes: Uint8Array, limits: OpenOptions) {
  const document = openDocument(bytes, { ...limits, parallel: false });
  document.renderPage(0, 300);
  return document.renderPage(1, 300);
}

function squareFont(advance: number): Uint8Array {
  return buildTrueTypeFont({
    glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
    advances: [advance, advance],
    cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[65, 1]] }],
  });
}

function pagesWithManyFonts(fontsPerPage: number): Uint8Array {
  const resources = (from: number) =>
    Array.from({ length: fontsPerPage }, (_, index) => `/F${index} ${from + index} 0 R`).join(' ');
  const content = Array.from(
    { length: fontsPerPage },
    (_, index) =>
      `BT /F${index} 8 Tf ${(index % 30) * 10} ${Math.floor(index / 30) * 18} Td (A) Tj ET`,
  ).join(' ');
  const fonts = Array.from(
    { length: fontsPerPage * 2 },
    (_, index) => [1000 + index, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'] as const,
  );
  const page = (number: number) =>
    `<< /Type /Page /MediaBox [0 0 300 400] /Resources << /Font << ${resources(number)} >> >> /Contents 4 0 R >>`;
  return buildTextPdf({
    fonts: [],
    content,
    extraObjects: [
      [2, '<< /Type /Pages /Kids [3 0 R 5 0 R] >>'],
      [3, page(1000)],
      [5, page(1000 + fontsPerPage)],
      ...fonts,
    ],
  });
}

describe('dibujo repartido entre varios núcleos', () => {
  test.skipIf(NEEDS_CORES)('dibuja byte a byte lo mismo que un solo núcleo', () => {
    const alone = render(ALL_FEATURES_PDF, ALONE);
    const shared = render(ALL_FEATURES_PDF, SHARED);

    expect(shared.workers).toBe(TEAM);
    expect(alone.workers).toBe(0);
    expect(shared.problems).toEqual(alone.problems);
    expect(shared.cropBox).toEqual(alone.cropBox);
    expect(shared.rotation).toBe(alone.rotation);
    expect(shared.userUnit).toBe(alone.userUnit);
    expect(shared.completion).toEqual(alone.completion);
    expect(firstDifference(shared.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test('no arranca workers hasta que la página lleva 3 segundos', () => {
    let now = 1000;
    const clock = spyOn(performance, 'now').mockImplementation(() => now);
    const remainingMilliseconds = mock(() => 0);
    const shared = shareDrawing(
      {
        file: FileBytes.whole(ALL_FEATURES_PDF),
        pageIndex: 0,
        longSidePixels: SIDE,
        width: SIDE,
        height: SIDE,
        documentLimits: {},
        cachedFonts: 0,
        kernels: () => new Map(),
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

  test.each([2.5, Number.NaN, -1, Number.POSITIVE_INFINITY])(
    'no reparte si se le piden %d workers',
    (wanted) => {
      expect(planWorkers({ ...ROOMY, wanted })).toBe(0);
    },
  );

  test('no pasa de 8 workers aunque se pidan más', () => {
    expect(planWorkers({ ...ROOMY, cores: 32, wanted: 20 })).toBe(8);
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

  test('no reparte una página que ya ha descomprimido entera una imagen grande', () => {
    const side = 6000;
    let shapes = `q 300 0 0 400 0 0 cm /Im Do Q `;
    for (let index = 0; index < 150; index++) {
      shapes += `0.2 0.4 0.6 rg ${index % 90} ${index} m ${(index % 90) + 90} ${index} l 60 90 l f `;
    }
    const bytes = imagePdf({
      dictionary: `/Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
      data: compressed(bandedRows(side, side, [40, 200])),
      content: shapes,
    });
    const clock = clockThatJumps(Math.floor(checksOfWholePage(bytes, 700) / 2));

    const result = render(bytes, { parallel: { ...SHARING_LATER, now: clock.now } }, 700);

    expect(clock.jumped()).toBe(true);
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

  test.skipIf(NEEDS_CORES)('dibuja igual repartida una página con guiones finísimos', () => {
    let lines = '0.2 0.3 0.7 RG [0.001 0.003] 0 d 9 w ';
    for (let index = 0; index < 40; index++) {
      lines += `0 ${index * 9} m 300 ${400 - index * 7} l S `;
    }
    const bytes = buildTextPdf({ fonts: [], content: lines });
    const alone = render(bytes, ALONE, 700);

    const shared = render(bytes, SHARED, 700);

    expect(shared.workers).toBe(TEAM);
    expect(firstDifference(shared.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test.skipIf(NEEDS_CORES)('reparte a mitad de la página y dibuja lo mismo', () => {
    const bytes = heavyPdf(150);
    const alone = render(bytes, ALONE, 700);
    const clock = clockThatJumps(Math.floor(checksOfWholePage(bytes, 700) / 2));

    const shared = render(bytes, { parallel: { ...SHARING_LATER, now: clock.now } }, 700);

    expect(clock.jumped()).toBe(true);
    expect(shared.workers).toBeGreaterThan(0);
    expect(firstDifference(shared.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test('sigue dibujando si los workers fallan a mitad de la página', () => {
    const bytes = heavyPdf(150);
    const alone = render(bytes, ALONE, 700);
    const clock = clockThatJumps(Math.floor(checksOfWholePage(bytes, 700) / 2));
    const workerSpecifier = new URL('./parallel-broken-worker.ts', import.meta.url).href;

    const result = render(
      bytes,
      {
        parallel: {
          ...SHARING_LATER,
          workerSpecifier,
          startTimeoutMilliseconds: 500,
          now: clock.now,
        },
      },
      700,
    );

    expect(clock.jumped()).toBe(true);
    expect(result.workers).toBe(0);
    expect(result.completion).toEqual({ kind: 'complete' });
    expect(firstDifference(result.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test.skipIf(NEEDS_CORES)('entrega lo que dibujan los workers cuando se agota el plazo', () => {
    const clock = clockThatJumps(10);
    const started = performance.now();

    const result = render(
      heavyPdf(60_000),
      { parallel: { ...SHARING_LATER, now: clock.now }, page: { maxMilliseconds: 1500 } },
      1000,
    );

    expect(clock.jumped()).toBe(true);
    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'time' });
    expect(result.workers).toBeGreaterThan(0);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test.skipIf(NEEDS_CORES)('no reparte con más retención de la que le quedaba a la página', () => {
    const first = squareFont(500);
    const bytes = twoPagesWithOwnFonts(first, squareFont(700));
    const limits = { maxRetainedBytes: Math.floor(first.length * 1.5) };
    const alone = secondPageAlone(bytes, limits);

    const shared = secondPageShared(bytes, limits);

    expect(alone.problems.join(' ')).toContain('fuente sustituta');
    expect(shared.problems).toEqual(alone.problems);
    expect(firstDifference(shared.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test.skipIf(NEEDS_CORES)('reparte la segunda página de un documento corriente', () => {
    const bytes = twoPagesWithOwnFonts(squareFont(500), squareFont(700));

    const shared = secondPageShared(bytes, {});

    expect(shared.workers).toBe(2);
    expect(firstDifference(shared.surface.pixels, secondPageAlone(bytes, {}).surface.pixels)).toBe(
      -1,
    );
  });

  test.skipIf(NEEDS_CORES)(
    'respeta el tope de fuentes del documento al repartir',
    () => {
      const bytes = pagesWithManyFonts(600);
      const alone = secondPageAlone(bytes, {});

      const shared = secondPageShared(bytes, {});

      expect(alone.problems.join(' ')).toContain('1024 fuentes');
      expect(shared.problems).toEqual(alone.problems);
      expect(firstDifference(shared.surface.pixels, alone.surface.pixels)).toBe(-1);
    },
    60_000,
  );

  test.skipIf(NEEDS_CORES)('tras repartir, la página siguiente conserva sus fuentes', () => {
    const program = buildTrueTypeFont({
      glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
      cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[65, 1]] }],
    });
    const bytes = twoPagesSharingFont(program);
    const limits = { maxRetainedBytes: Math.floor(program.length * 1.5) };
    const alone = openDocument(bytes, { ...limits, parallel: false });
    const expected = [alone.renderPage(0, 700), alone.renderPage(1, 700)];
    const clock = clockThatJumps(Math.floor(checksOfWholePage(bytes, 700) / 2));
    const document = openDocument(bytes, {
      ...limits,
      parallel: { ...SHARING_LATER, now: clock.now },
    });

    const first = document.renderPage(0, 700);
    const second = document.renderPage(1, 700);

    expect(first.workers).toBeGreaterThan(0);
    expect(second.problems).toEqual(expected[1]?.problems ?? []);
    expect(
      firstDifference(
        second.surface.pixels,
        expected[1]?.surface.pixels ?? new Uint8ClampedArray(),
      ),
    ).toBe(-1);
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
    const status = new SharedArrayBuffer(statusBytes(1));
    const pixels = new SharedArrayBuffer(side * side * 4);
    const job: PageJob = {
      bytes: heavyPdf(8000),
      pageIndex: 0,
      longSidePixels: side,
      documentLimits: {},
      cachedFonts: 0,
      kernels: new Map(),
      pageLimits: {},
      deadline: performance.timeOrigin + performance.now() + 20_000,
      stripeIndex: 0,
      stripeCount: 1,
      status,
      sharedPixels: pixels,
      report: new SharedArrayBuffer(REPORT_BYTES),
    };
    const slots = new Int32Array(status);
    const worker = new Worker(new URL('../src/render/page-worker.ts', import.meta.url), {
      workerData: job,
    });
    try {
      while (Atomics.load(slots, stateSlot(0)) === PENDING_STATE) await Bun.sleep(1);
      Atomics.store(slots, ABORT_SLOT, 1);
      while (Atomics.load(slots, stateSlot(0)) === DRAWING_STATE) await Bun.sleep(1);

      expect(new Uint8Array(pixels).some((value) => value !== 0)).toBe(false);
    } finally {
      await worker.terminate();
    }
  }, 20_000);

  test.skipIf(NEEDS_CORES)(
    'no acepta la página si el último worker falla mientras se mira el estado',
    () => {
      const result = withSlowFirstRead(1500, () =>
        render(ALL_FEATURES_PDF, { parallel: scripted('late-failure') }),
      );

      expect(result.workers).toBe(0);
    },
  );

  test.skipIf(NEEDS_CORES)('termina la página si un worker entrega un informe ilegible', () => {
    const alone = render(ALL_FEATURES_PDF, ALONE);

    const garbled = render(ALL_FEATURES_PDF, { parallel: scripted('garbled') });

    expect(garbled.workers).toBe(0);
    expect(garbled.problems).toEqual(alone.problems);
    expect(firstDifference(garbled.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

  test.skipIf(NEEDS_CORES)(
    'un worker vivo no tapa a otro que ha enmudecido',
    () => {
      const started = performance.now();

      const result = render(ALL_FEATURES_PDF, {
        parallel: { ...scripted('lopsided'), stallTimeoutMilliseconds: 300 },
      });

      expect(result.workers).toBe(0);
      expect(performance.now() - started).toBeLessThan(4000);
    },
    20_000,
  );

  test.skipIf(NEEDS_CORES)('no acepta una entrega que llega fuera de plazo', () => {
    const result = withSlowFirstRead(2500, () =>
      render(ALL_FEATURES_PDF, {
        parallel: scripted('punctual'),
        page: { maxMilliseconds: 1500 },
      }),
    );

    expect(result.workers).toBe(0);
    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'time' });
  });

  test.skipIf(NEEDS_CORES)(
    'los workers reciben el vencimiento de la página, no su duración',
    () => {
      const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-'));
      const marker = join(directory, 'vencimiento');
      process.env.TARTESOPDF_DEADLINE_MARKER = marker;
      try {
        const before = performance.timeOrigin + performance.now();
        render(ALL_FEATURES_PDF, {
          parallel: scripted('punctual'),
          page: { maxMilliseconds: 20_000 },
        });
        const after = performance.timeOrigin + performance.now();

        const deadline = Number(readFileSync(marker, 'utf8'));
        expect(deadline).toBeGreaterThan(before);
        expect(deadline).toBeLessThan(after + 20_000);
      } finally {
        delete process.env.TARTESOPDF_DEADLINE_MARKER;
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  test('un worker con el plazo vencido no dibuja', async () => {
    const side = 700;
    const status = new SharedArrayBuffer(statusBytes(1));
    const pixels = new SharedArrayBuffer(side * side * 4);
    const job: PageJob = {
      bytes: heavyPdf(150),
      pageIndex: 0,
      longSidePixels: side,
      documentLimits: {},
      cachedFonts: 0,
      kernels: new Map(),
      pageLimits: {},
      deadline: performance.timeOrigin + performance.now() - 1,
      stripeIndex: 0,
      stripeCount: 1,
      status,
      sharedPixels: pixels,
      report: new SharedArrayBuffer(REPORT_BYTES),
    };
    const worker = new Worker(new URL('../src/render/page-worker.ts', import.meta.url), {
      workerData: job,
    });
    try {
      const slots = new Int32Array(status);
      while (Atomics.load(slots, stateSlot(0)) <= DRAWING_STATE) await Bun.sleep(1);

      expect(new Uint8Array(pixels).every((value) => value === 0 || value === 255)).toBe(true);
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
