import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { BudgetExhaustedError, PageBudget } from '../src/cos/budget.ts';
import { CosDocument } from '../src/cos/document.ts';
import type { PdfStream } from '../src/cos/objects.ts';
import { PdfError } from '../src/cos/pdf-error.ts';
import { XrefEntryBudget } from '../src/cos/xref-section.ts';
import { buildClassicPdf, buildCompressedPdf, type PdfFixture } from './pdf-builder.ts';

function exhaustedResource(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof BudgetExhaustedError) return error.resource;
    throw error;
  }
  return undefined;
}

function zeros(length: number): PdfFixture {
  return { dictionary: '/Filter /FlateDecode', data: deflateSync(new Uint8Array(length)) };
}

function openWithStreams(
  count: number,
  length: number,
  options?: { readonly maxRetainedBytes: number },
): { document: CosDocument; streams: PdfStream[] } {
  const objects = new Map<number, PdfFixture>([[1, '<< /Type /Catalog >>']]);
  for (let index = 0; index < count; index += 1) objects.set(index + 2, zeros(length));
  const document = CosDocument.open(buildClassicPdf(objects, '/Root 1 0 R'), options);
  const streams: PdfStream[] = [];
  for (let index = 0; index < count; index += 1) {
    const value = document.resolve({ kind: 'reference', objectNumber: index + 2, generation: 0 });
    if (value === null || typeof value !== 'object' || value.kind !== 'stream') {
      throw new Error('Se esperaba un stream');
    }
    streams.push(value);
  }
  return { document, streams };
}

test('el presupuesto de página se agota por trabajo y sigue agotado', () => {
  const budget = new PageBudget({ maxWork: 100 });

  budget.chargeWork(100);

  expect(exhaustedResource(() => budget.chargeWork(1))).toBe('work');
  expect(exhaustedResource(() => budget.checkDeadline())).toBe('work');
});

test('el plazo se comprueba cada cierto trabajo, no en cada cargo', () => {
  let readings = 0;
  const budget = new PageBudget({
    maxMilliseconds: 10,
    now: () => {
      readings += 1;
      return readings === 1 ? 0 : 11;
    },
  });
  let charges = 0;

  const resource = exhaustedResource(() => {
    for (;;) {
      budget.chargeWork(1);
      charges += 1;
    }
  });

  expect(resource).toBe('time');
  expect(charges).toBeGreaterThan(10_000);
  expect(readings).toBe(2);
});

test('muchos streams medianos agotan los bytes descomprimidos de la página', () => {
  const { document, streams } = openWithStreams(5, 1000);
  const budget = new PageBudget({ maxDecodedBytes: 3500 });
  const lengths: number[] = [];

  const resource = exhaustedResource(() => {
    document.withPageBudget(budget, () => {
      for (const stream of streams) lengths.push(document.readStream(stream).length);
    });
  });

  expect(resource).toBe('decoded-bytes');
  expect(lengths).toEqual([1000, 1000, 1000]);
});

test('fuera del presupuesto de una página los streams se leen como siempre', () => {
  const { document, streams } = openWithStreams(1, 1000);
  const budget = new PageBudget({ maxDecodedBytes: 10 });

  exhaustedResource(() =>
    document.withPageBudget(budget, () => document.readStream(streams[0] as PdfStream)),
  );

  expect(document.readStream(streams[0] as PdfStream)).toHaveLength(1000);
});

test('lo que se descomprime para conservarlo tiene un tope por documento', () => {
  const { document, streams } = openWithStreams(3, 1000, { maxRetainedBytes: 2500 });
  const read = (index: number) => document.readRetainedStream(streams[index] as PdfStream);

  read(0);
  read(1);

  expect(() => read(2)).toThrow(PdfError);
  expect(() => read(2)).toThrow(/conservar/);
  expect(document.readStream(streams[2] as PdfStream)).toHaveLength(1000);
});

test('los streams xref de un documento comparten un tope de bytes descomprimidos', () => {
  const budget = new XrefEntryBudget(100);

  budget.chargeDecodedBytes(60);

  expect(budget.remainingDecodedBytes).toBe(40);
  expect(() => budget.chargeDecodedBytes(41)).toThrow(PdfError);
});

test('cuenta lo que queda por conservar y avisa de lo que deniega', () => {
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
      [3, zeros(100)],
      [4, zeros(100)],
    ]),
    '/Root 1 0 R',
  );
  const document = CosDocument.open(bytes, { maxRetainedBytes: 150 });
  const stream = (number: number) => {
    const value = document.resolve({ kind: 'reference', objectNumber: number, generation: 0 });
    if (typeof value !== 'object' || value?.kind !== 'stream') throw new Error('Falta el stream');
    return value;
  };

  document.readRetainedStream(stream(3));

  expect(document.remainingLimits.maxRetainedBytes).toBe(50);
  expect(document.retentionDenied).toBe(false);
  expect(() => document.readRetainedStream(stream(4))).toThrow('conservar');
  expect(document.retentionDenied).toBe(true);
});

test('avisa también cuando deniega un stream de objetos', () => {
  const bytes = buildCompressedPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
    ]),
    '/Root 1 0 R',
  );
  const document = CosDocument.open(bytes, { maxRetainedBytes: 10 });

  expect(() => document.resolve({ kind: 'reference', objectNumber: 2, generation: 0 })).toThrow(
    PdfError,
  );
  expect(document.retentionDenied).toBe(true);
});

describe('plazo de las páginas que pasan su tiempo en funciones', () => {
  function clocked(): { budget: PageBudget; at: (time: number) => void } {
    let now = 0;
    const budget = new PageBudget({
      maxMilliseconds: 10,
      maxFunctionMilliseconds: 30,
      now: () => now,
    });
    return {
      budget,
      at: (time) => {
        now = time;
      },
    };
  }

  test('se alarga cuando las funciones ocupan la mayor parte', () => {
    const { budget, at } = clocked();
    at(2);
    budget.beginFunctionWork();
    at(20);

    expect(exhaustedResource(() => budget.checkDeadline())).toBeUndefined();
    budget.endFunctionWork();
    expect(budget.remainingMilliseconds).toBe(10);
    at(31);
    expect(exhaustedResource(() => budget.checkDeadline())).toBe('time');
  });

  test('cuenta el tiempo de compilar como trabajo de función', () => {
    const { budget, at } = clocked();
    budget.beginCompilation();
    at(8);
    budget.endCompilation();
    at(11);

    expect(exhaustedResource(() => budget.checkDeadline())).toBeUndefined();
  });

  test('no se alarga cuando las funciones ocupan la menor parte', () => {
    const { budget, at } = clocked();
    budget.beginFunctionWork();
    at(4);
    budget.endFunctionWork();
    at(11);

    expect(exhaustedResource(() => budget.checkDeadline())).toBe('time');
  });

  test('no se alarga si quien dibuja no pide el plazo largo', () => {
    let now = 0;
    const budget = new PageBudget({ maxMilliseconds: 10, now: () => now });
    budget.beginFunctionWork();
    now = 11;

    expect(exhaustedResource(() => budget.checkDeadline())).toBe('time');
  });

  test('no se alarga si aún no ha pasado tiempo ni hay trabajo de funciones', () => {
    expect(clocked().budget.remainingMilliseconds).toBe(10);
  });

  test('un reloj que retrocede ni alarga el plazo ni resta trabajo de funciones', () => {
    const idle = clocked();
    idle.at(-1);
    expect(idle.budget.remainingMilliseconds).toBe(11);

    const busy = clocked();
    busy.budget.beginFunctionWork();
    busy.at(6);
    busy.budget.endFunctionWork();
    busy.budget.beginFunctionWork();
    busy.at(1);
    busy.budget.endFunctionWork();
    busy.at(11);
    expect(exhaustedResource(() => busy.budget.checkDeadline())).toBeUndefined();
  });
});
