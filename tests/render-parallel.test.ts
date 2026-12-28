import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { type OpenOptions, openDocument } from '../src/render/open-document.ts';
import { ALL_FEATURES_PDF, heavyPdf } from './parallel-fixtures.ts';

const SIDE = 331;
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
  test('dibuja byte a byte lo mismo que un solo núcleo', () => {
    const alone = render(ALL_FEATURES_PDF, ALONE);
    const shared = render(ALL_FEATURES_PDF, SHARED);

    expect(shared.workers).toBe(3);
    expect(alone.workers).toBe(0);
    expect(shared.problems).toEqual(alone.problems);
    expect(shared.completion).toEqual(alone.completion);
    expect(firstDifference(shared.surface.pixels, alone.surface.pixels)).toBe(-1);
  });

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

  test('entrega lo que dibujan los workers cuando se agota el plazo', () => {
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
