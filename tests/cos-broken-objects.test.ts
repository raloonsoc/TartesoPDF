import { expect, test } from 'bun:test';
import { constants, deflateSync } from 'node:zlib';
import { BudgetExhaustedError, PageBudget } from '../src/cos/budget.ts';
import { CosDocument } from '../src/cos/document.ts';
import type { PdfDictionary, PdfReference } from '../src/cos/objects.ts';
import { FilterDamageError } from '../src/filters/filter-error.ts';
import { PdfError, PdfStreamLimitError, PdfUnrecoverableError } from '../src/cos/pdf-error.ts';
import { readPages } from '../src/cos/page-tree.ts';
import { decodeStream } from '../src/cos/stream-decoder.ts';
import { DeflateWriter } from './flate-fixtures.ts';
import { buildClassicPdf, buildCompressedPdf, type PdfFixture } from './pdf-builder.ts';

const CATALOG = '<< /Type /Catalog >>';
const BROKEN = '[0 0 >>';

function reference(objectNumber: number): PdfReference {
  return { kind: 'reference', objectNumber, generation: 0 };
}

function open(objects: ReadonlyMap<number, PdfFixture>): CosDocument {
  return CosDocument.open(buildClassicPdf(objects, '/Root 1 0 R'));
}

function failure(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

test('un objeto roto se analiza una sola vez aunque se pida muchas', () => {
  const document = open(
    new Map([
      [1, CATALOG],
      [2, BROKEN],
    ]),
  );

  const first = failure(() => document.resolve(reference(2)));
  const second = failure(() => document.resolve(reference(2)));

  expect(first).toBeInstanceOf(PdfError);
  expect(second).toBe(first);
});

test('leer un objeto nuevo respeta el plazo de la página', () => {
  const document = open(
    new Map([
      [1, CATALOG],
      [2, BROKEN],
    ]),
  );
  let now = 0;
  const budget = new PageBudget({ maxMilliseconds: 10, now: () => now });
  now = 11;

  const error = document.withPageBudget(budget, () =>
    failure(() => document.resolve(reference(2))),
  );

  expect(error).toBeInstanceOf(BudgetExhaustedError);
});

test('un fallo por profundidad no condena al objeto cuando se pide desde más cerca', () => {
  const last = 33;
  const objects = new Map<number, PdfFixture>([[1, CATALOG]]);
  for (let number = 2; number < last; number += 1) objects.set(number, `${number + 1} 0 R`);
  objects.set(last, {
    dictionary: `/Length ${last + 1} 0 R`,
    data: new Uint8Array(1),
  });
  objects.set(last + 1, '1');
  const document = open(objects);

  expect(() => document.resolve(reference(2))).toThrow(PdfError);

  expect(document.resolve(reference(last))).toMatchObject({ kind: 'stream' });
});

test('un fallo por profundidad no condena al stream de objetos', () => {
  const first = 2;
  const last = 32;
  const compressed = 40;
  const objects = new Map<number, PdfFixture>([[1, CATALOG]]);
  for (let number = first; number <= last; number += 1) {
    const length = number === last ? compressed : number + 1;
    objects.set(number, { dictionary: `/Length ${length} 0 R`, data: new Uint8Array(1) });
  }
  objects.set(compressed, '1');
  const document = CosDocument.open(buildCompressedPdf(objects, '/Root 1 0 R'));

  expect(() => document.resolve(reference(first))).toThrow(PdfError);

  expect(document.resolve(reference(compressed))).toBe(1);
});

test('un stream estricto dañado no guarda en el error lo que llegó a decodificar', () => {
  const data = deflateSync(new Uint8Array(1000)).subarray(0, -4);
  const document = open(
    new Map<number, PdfFixture>([
      [1, CATALOG],
      [2, { dictionary: '/Filter /FlateDecode', data }],
      [3, { dictionary: '/Filter /ASCIIHexDecode', data: new TextEncoder().encode('4869zz') }],
    ]),
  );

  for (const number of [2, 3]) {
    const stream = document.resolve(reference(number));
    if (stream === null || typeof stream !== 'object' || stream.kind !== 'stream') {
      throw new Error('Se esperaba un stream');
    }
    const error = failure(() => document.readStream(stream));
    expect(error).toBeInstanceOf(PdfError);
    expect(error instanceof Error && error.cause instanceof FilterDamageError).toBe(false);
  }
});

test('el tope y el cobro de un stream dañado son iguales en los dos modos', () => {
  const data = Uint8Array.from(deflateSync(new Uint8Array(1000)));
  data[data.length - 1] = (data.at(-1) ?? 0) ^ 1;
  const dictionary: PdfDictionary = {
    kind: 'dictionary',
    entries: new Map([['Filter', { kind: 'name', value: 'FlateDecode' }]]),
  };
  const decode = (limit: number, onDamage: (() => void) | undefined) => {
    let charged = 0;
    const charge = (bytes: number) => {
      charged += bytes;
      return limit;
    };
    const error = failure(() =>
      decodeStream(data, dictionary, (object) => object, limit, false, { charge, onDamage }),
    );
    return { charged, error };
  };

  for (const onDamage of [undefined, () => {}]) {
    expect(decode(500, onDamage).error).toBeInstanceOf(PdfStreamLimitError);
  }
  expect(decode(1000, undefined).charged).toBeGreaterThan(0);
  expect(decode(1000, undefined).charged).toBe(decode(1000, () => {}).charged);
});

test('un stream de bloques vacíos respeta el plazo de la página', () => {
  const writer = new DeflateWriter();
  for (let index = 0; index < 100_000; index += 1) writer.emptyFixedBlock();
  const document = open(
    new Map<number, PdfFixture>([
      [1, CATALOG],
      [2, { dictionary: '/Filter /FlateDecode', data: writer.flush() }],
    ]),
  );
  const stream = document.resolve(reference(2));
  if (stream === null || typeof stream !== 'object' || stream.kind !== 'stream') {
    throw new Error('Se esperaba un stream');
  }
  let now = 0;
  const budget = new PageBudget({ maxMilliseconds: 10, now: () => now++ * 6 });

  const error = failure(() => document.withPageBudget(budget, () => document.readStream(stream)));

  expect(error).toBeInstanceOf(BudgetExhaustedError);
});

function openFlushedObjectStream(clock: { time: number }): CosDocument {
  const bytes = buildCompressedPdf(
    new Map([[1, '<< /Type /Font >>']]),
    '/Root << /Type /Catalog /Pages << /Type /Pages /Kids [] >> >>',
    '',
    (data) => deflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH }),
  );
  return CosDocument.open(bytes, { maxOpenMilliseconds: 10, now: () => clock.time });
}

test('un stream de objetos leído durante la apertura conserva su plazo', () => {
  const clock = { time: 0 };
  const document = openFlushedObjectStream(clock);
  clock.time = 11;

  const error = failure(() => document.resolve(reference(1)));

  expect(error).toBeInstanceOf(PdfUnrecoverableError);
});

test('terminada la apertura, un plazo antiguo no impide leer un stream de objetos', () => {
  const clock = { time: 0 };
  const document = openFlushedObjectStream(clock);
  readPages(document);
  clock.time = 1000;

  expect(document.resolve(reference(1))).toMatchObject({ kind: 'dictionary' });
});
