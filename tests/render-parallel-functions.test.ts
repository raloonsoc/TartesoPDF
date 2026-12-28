import { expect, spyOn, test } from 'bun:test';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { PageBudget } from '../src/cos/budget.ts';
import {
  PARTIAL_SLOT,
  type PageJob,
  REPORT_BYTES,
  sharedNow,
  statusBytes,
} from '../src/render/page-job.ts';
import { openPage, pageBytes, type PageSpec, stream } from './page-fixtures.ts';

const NEEDS_CORES = availableParallelism() < 3;
const PAGE = functionPage(3000);
const ENDLESS_PAGE = functionPage(60_000);
const WORKER_MILLISECONDS = 5000;

function functionPage(rounds: number): PageSpec {
  const program = `{ ${'0.999 mul 0.05 add '.repeat(rounds)} exch 100 div 0.5 }`;
  return {
    content: '/S sh',
    resources: '<< /Shading << /S 5 0 R >> >>',
    objects: [
      [5, '<< /ShadingType 1 /ColorSpace /DeviceRGB /Domain [0 100 0 100] /Function 6 0 R >>'],
      [6, stream(program, '/FunctionType 4 /Domain [0 100 0 100] /Range [0 1 0 1 0 1]')],
    ],
  };
}

const LATER = {
  startAfterMilliseconds: 100,
  maxWorkers: 2,
  maxResidentBytes: Number.POSITIVE_INFINITY,
  startTimeoutMilliseconds: 20_000,
};

test.skipIf(NEEDS_CORES)(
  'pasa a los hilos las funciones ya compiladas',
  () => {
    const workerSpecifier = new URL('./parallel-kernels-worker.ts', import.meta.url).href;
    let time = 0;
    const end = PageBudget.prototype.endCompilation;
    const compilation = spyOn(PageBudget.prototype, 'endCompilation').mockImplementation(function (
      this: PageBudget,
    ) {
      end.call(this);
      time = LATER.startAfterMilliseconds;
    });
    try {
      const parallel = { ...LATER, workerSpecifier, now: () => time };
      const document = openPage(PAGE, { parallel });

      expect(document.renderPage(0, 600).problems).toEqual(['funciones: 1']);
    } finally {
      compilation.mockRestore();
    }
  },
  30_000,
);

test.skipIf(NEEDS_CORES)(
  'dibujan lo mismo que un solo núcleo con la función recibida',
  () => {
    const alone = openPage(PAGE, { parallel: false }).renderPage(0, 600);
    const shared = openPage(PAGE, { parallel: LATER }).renderPage(0, 600);

    expect(Buffer.from(shared.surface.pixels).equals(Buffer.from(alone.surface.pixels))).toBe(true);
    expect(shared.completion).toEqual({ kind: 'complete' });
  },
  30_000,
);

test.skipIf(NEEDS_CORES)(
  'no reparte mientras compila, para poder pasar el código',
  () => {
    const workerSpecifier = new URL('./parallel-kernels-worker.ts', import.meta.url).href;
    let time = 0;
    const begin = PageBudget.prototype.beginCompilation;
    const compilation = spyOn(PageBudget.prototype, 'beginCompilation').mockImplementation(
      function (this: PageBudget) {
        time = LATER.startAfterMilliseconds;
        begin.call(this);
      },
    );
    try {
      const parallel = { ...LATER, workerSpecifier, now: () => time };
      const document = openPage(PAGE, { parallel });

      expect(document.renderPage(0, 600).problems).toEqual(['funciones: 1']);
    } finally {
      compilation.mockRestore();
    }
  },
  30_000,
);

test('un hilo no alarga por su cuenta el plazo que le da el principal', async () => {
  const side = 2000;
  const status = new SharedArrayBuffer(statusBytes(1));
  const job: PageJob = {
    bytes: pageBytes(ENDLESS_PAGE),
    pageIndex: 0,
    longSidePixels: side,
    documentLimits: {},
    cachedFonts: 0,
    kernels: new Map(),
    pageLimits: { maxFunctionMilliseconds: 60_000 },
    deadline: sharedNow() + WORKER_MILLISECONDS,
    stripeIndex: 0,
    stripeCount: 1,
    status,
    pixels: new SharedArrayBuffer(side * side * 4),
    report: new SharedArrayBuffer(REPORT_BYTES),
  };
  const worker = new Worker(new URL('../src/render/page-worker.ts', import.meta.url), {
    workerData: job,
  });
  await new Promise((done, failed) => {
    worker.on('exit', done);
    worker.on('error', failed);
  });

  expect(new Int32Array(status)[PARTIAL_SLOT]).toBe(1);
}, 30_000);
