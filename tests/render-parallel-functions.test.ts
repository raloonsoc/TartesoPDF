import { expect, spyOn, test } from 'bun:test';
import { availableParallelism } from 'node:os';
import { PageBudget } from '../src/cos/budget.ts';
import { openPage, type PageSpec, stream } from './page-fixtures.ts';

const NEEDS_CORES = availableParallelism() < 3;
const PROGRAM = `{ ${'0.999 mul 0.05 add '.repeat(3000)} exch 100 div 0.5 }`;
const PAGE: PageSpec = {
  content: '/S sh',
  resources: '<< /Shading << /S 5 0 R >> >>',
  objects: [
    [5, '<< /ShadingType 1 /ColorSpace /DeviceRGB /Domain [0 100 0 100] /Function 6 0 R >>'],
    [6, stream(PROGRAM, '/FunctionType 4 /Domain [0 100 0 100] /Range [0 1 0 1 0 1]')],
  ],
};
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
    const document = openPage(PAGE, { parallel: { ...LATER, workerSpecifier } });

    expect(document.renderPage(0, 600).problems).toEqual(['funciones: 1']);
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
