import { expect, test } from 'bun:test';
import { readCompressedObject, readObjectStream } from '../src/cos/object-stream.ts';
import { PdfError } from '../src/cos/pdf-error.ts';
import { XrefEntries } from '../src/cos/xref-entries.ts';
import { MAX_OBJECT_NUMBER } from '../src/cos/xref-section.ts';

test('la tabla xref conserva entradas dispersas hasta el mayor número de objeto', () => {
  const entries = new XrefEntries();
  entries.set(MAX_OBJECT_NUMBER, { kind: 'offset', offset: 2 ** 40, generation: 70_000 });
  entries.set(5000, { kind: 'compressed', streamNumber: 7, index: 3 });
  entries.set(1, { kind: 'free' });

  expect([...entries.entries()]).toEqual([
    [1, { kind: 'free' }],
    [5000, { kind: 'compressed', streamNumber: 7, index: 3 }],
    [MAX_OBJECT_NUMBER, { kind: 'offset', offset: 2 ** 40, generation: 70_000 }],
  ]);
  expect(entries.has(1)).toBe(true);
  expect(entries.has(2)).toBe(false);
});

test.each([-1, 0.5, MAX_OBJECT_NUMBER + 1, Number.MAX_SAFE_INTEGER])(
  'la tabla xref no tiene ni admite el número de objeto %d',
  (number) => {
    const entries = new XrefEntries();

    expect(entries.get(number)).toBeUndefined();
    expect(() => entries.set(number, { kind: 'free' })).toThrow(PdfError);
  },
);

function objectStream(header: string, body: string) {
  const bytes = new TextEncoder().encode(header + body);
  return readObjectStream(bytes, header.trim().split(/\s+/).length / 2, header.length);
}

test.each([0, 1, 2, 99, -1])(
  'un objeto comprimido se encuentra aunque la xref diga que está en la posición %d',
  (index) => {
    const stream = objectStream('9 0 4 3 6 6 ', '11 22 33 ');

    expect(readCompressedObject(stream, 4, index)).toBe(22);
    expect(readCompressedObject(stream, 6, index)).toBe(33);
    expect(() => readCompressedObject(stream, 5, index)).toThrow(PdfError);
  },
);

test('rechaza un número repetido aunque no sea consecutivo en la cabecera', () => {
  expect(() => objectStream('9 0 4 3 9 6 ', '11 22 33 ')).toThrow(PdfError);
});
