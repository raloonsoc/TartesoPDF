import { expect, test } from 'bun:test';
import { BudgetExhaustedError, PageBudget } from '../src/cos/budget.ts';
import { CosDocument } from '../src/cos/document.ts';
import type { PdfReference } from '../src/cos/objects.ts';
import { PdfError } from '../src/cos/pdf-error.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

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
