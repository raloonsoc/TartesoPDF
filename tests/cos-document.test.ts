import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { CosDocument } from '../src/cos/document.ts';
import {
  MAX_INDIRECT_NUMBER_CANDIDATES,
  MAX_INDIRECT_NUMBER_CANDIDATES_PER_KEY,
} from '../src/cos/object-scan.ts';
import type { PdfObject, PdfReference, PdfStream } from '../src/cos/objects.ts';
import { readPages } from '../src/cos/page-tree.ts';
import { PdfError, PdfUnrecoverableError } from '../src/cos/pdf-error.ts';
import { decodeStream } from '../src/cos/stream-decoder.ts';
import { FilterError, FilterLimitError } from '../src/filters/filter-error.ts';
import { buildClassicPdf, buildCompressedPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
function reference(objectNumber: number, generation = 0): PdfReference {
  return { kind: 'reference', objectNumber, generation };
}

function resolveStream(document: CosDocument, number: number): PdfStream {
  const value = document.resolve(reference(number));
  if (typeof value === 'object' && value?.kind === 'stream') return value;
  throw new Error('Se esperaba un stream para la prueba');
}

function pageObjects(): Map<number, string> {
  return new Map([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] >>'],
  ]);
}

function expectSinglePage(document: CosDocument): void {
  const pages = readPages(document);
  expect(pages).toHaveLength(1);
  expect(pages[0]).toMatchObject({
    kind: 'page',
    mediaBox: { left: 0, bottom: 0, right: 120, top: 340 },
  });
}

function concatenate(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((length, part) => length + part.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function indexOfBytes(haystack: Uint8Array, needle: string): number {
  const target = encoder.encode(needle);
  outer: for (let start = 0; start <= haystack.length - target.length; start += 1) {
    for (let offset = 0; offset < target.length; offset += 1) {
      if (haystack[start + offset] !== target[offset]) continue outer;
    }
    return start;
  }
  return -1;
}

test('abre una tabla xref con varias subsecciones y resuelve las referencias', () => {
  const bytes = buildClassicPdf(
    new Map([
      [1, '12'],
      [4, '1 0 R'],
    ]),
    '/Root 4 0 R',
  );
  const document = CosDocument.open(bytes);
  expect(document.trailer.entries.get('Root')).toEqual(reference(4));
  expect(document.resolve(reference(4))).toBe(12);
  expect(document.resolve(reference(1, 1))).toBeNull();
  expect(document.resolve(reference(2))).toBeNull();
});

test('resuelve los mismos objetos en una tabla y en un stream xref con predictor PNG', () => {
  const objects = new Map([
    [1, '12'],
    [4, '1 0 R'],
    [6, '(café)'],
  ]);
  const classic = CosDocument.open(buildClassicPdf(objects, '/Root 4 0 R'));
  const compressed = CosDocument.open(buildCompressedPdf(objects, '/Root 4 0 R'));
  for (const number of objects.keys()) {
    expect(compressed.resolve(reference(number))).toEqual(classic.resolve(reference(number)));
  }
  expect(compressed.trailer.entries.get('Root')).toEqual(reference(4));
  expect(compressed.resolve(reference(1, 1))).toBeNull();
});

test('valida la longitud indirecta del stream sin confundir los datos con endstream', () => {
  const data = encoder.encode('abc\nendstream\nxyz');
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, { data, dictionary: '/Length 2 0 R' }],
      [2, String(data.length)],
    ]),
  );
  const document = CosDocument.open(bytes);
  expect(document.readStream(resolveStream(document, 1))).toEqual(data);
});

test.each([
  ['corta', '/Length 2'],
  ['larga', '/Length 300'],
  ['que no es un número', '/Length (rota)'],
])('tolera una longitud %s si endstream y endobj permiten verificar el final', (_name, length) => {
  const data = Uint8Array.of(1, 2, 3);
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, { data, dictionary: length }],
      [2, '42'],
    ]),
  );
  const document = CosDocument.open(bytes);
  expect(document.readStream(resolveStream(document, 1))).toEqual(data);
  expect(document.resolve(reference(2))).toBe(42);
});

test('tolera una longitud falsa en el stream de objetos comprimidos', () => {
  const bytes = buildCompressedPdf(new Map([[1, '42']]), '', '/Length 2');
  const document = CosDocument.open(bytes);
  expect(document.resolve(reference(1))).toBe(42);
});

test('no invade el siguiente stream al recuperar una longitud falsa sin endstream', () => {
  const firstData = encoder.encode('abc');
  const secondData = encoder.encode('xyz');
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, { data: firstData, dictionary: '/Length 2' }],
      [2, { data: secondData, dictionary: '' }],
    ]),
  );
  const broken = encoder.encode(decoder.decode(bytes).replace('endstream', 'endstreaX'));
  const document = CosDocument.open(broken);
  expect(() => document.resolve(reference(1))).toThrow(PdfError);
  const second = document.resolve(reference(2));
  expect(typeof second).toBe('object');
  if (typeof second === 'object' && second?.kind === 'stream') {
    expect(document.readStream(second)).toEqual(secondData);
  }
});

test('rechaza un stream sin endstream y endobj verificables aunque la longitud sea falsa', () => {
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([[1, { data: encoder.encode('abc'), dictionary: '/Length 2' }]]),
  );
  const broken = encoder.encode(decoder.decode(bytes).replace('endstream', 'endstreaX'));
  const document = CosDocument.open(broken);
  expect(() => document.resolve(reference(1))).toThrow(PdfError);
});

test('reconstruye una xref desplazada y abre las páginas', () => {
  const base = buildClassicPdf(pageObjects(), '/Root 1 0 R');
  const shifted = concatenate(encoder.encode('basura\n'), base);
  expectSinglePage(CosDocument.open(shifted));
});

test('reconstruye una xref ausente y abre las páginas', () => {
  const base = decoder.decode(buildClassicPdf(pageObjects(), '/Root 1 0 R'));
  const cut = base.indexOf('xref\n');
  expect(cut).toBeGreaterThan(0);
  expectSinglePage(CosDocument.open(encoder.encode(base.slice(0, cut))));
});

test('reconstruye un tráiler ausente recuperando el catálogo', () => {
  const base = decoder.decode(buildClassicPdf(pageObjects(), '/Root 1 0 R'));
  const trailerStart = base.indexOf('trailer\n');
  const startxref = base.indexOf('startxref\n');
  expect(trailerStart).toBeGreaterThan(0);
  expect(startxref).toBeGreaterThan(trailerStart);
  const damaged = encoder.encode(base.slice(0, trailerStart) + base.slice(startxref));
  expectSinglePage(CosDocument.open(damaged));
});

test('reconstruye la xref de un documento con objetos comprimidos al faltar startxref', () => {
  const base = buildCompressedPdf(pageObjects(), '/Root 1 0 R');
  const startxref = indexOfBytes(base, 'startxref\n');
  expect(startxref).toBeGreaterThan(0);
  expectSinglePage(CosDocument.open(base.subarray(0, startxref)));
});

test('al reconstruir la xref ignora objetos falsos dentro de un stream binario', () => {
  const fake = encoder.encode(
    '\n1 0 obj\n<< /Type /Catalog /Pages 9 0 R >>\nendobj\n' +
      '5 0 obj\n<< /Type /Page /MediaBox [0 0 999 999] >>\nendobj\n',
  );
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] >>'],
    [4, { data: fake, dictionary: '/Length 1' }],
  ]);
  const base = decoder.decode(buildClassicPdf(objects, '/Root 1 0 R'));
  const cut = base.indexOf('xref\n');
  expect(cut).toBeGreaterThan(0);
  const document = CosDocument.open(encoder.encode(base.slice(0, cut)));
  expect(document.resolve(reference(5))).toBeNull();
  expectSinglePage(document);
});

test('un PDF truncado antes de la xref conserva sus páginas al reconstruirla', () => {
  const base = decoder.decode(buildClassicPdf(pageObjects(), '/Root 1 0 R'));
  const cut = base.indexOf('xref\n');
  expect(cut).toBeGreaterThan(0);
  expectSinglePage(CosDocument.open(encoder.encode(base.slice(0, cut - 1))));
});

test('en una xref reconstruida prevalece la última definición del objeto', () => {
  const base = buildClassicPdf(pageObjects(), '/Root 1 0 R');
  const update = encoder.encode('3 0 obj\n<< /Type /Page /MediaBox [0 0 300 400] >>\nendobj\n');
  const damaged = encoder.encode(
    decoder.decode(base).replace(/startxref\n\d+\n/, 'startxref\n999999\n'),
  );
  const document = CosDocument.open(concatenate(damaged, update));
  expect(readPages(document)[0]).toMatchObject({
    kind: 'page',
    mediaBox: { left: 0, bottom: 0, right: 300, top: 400 },
  });
});

test('no oculta el tope de secciones xref cuando existe un catálogo recuperable', () => {
  const header =
    '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] >>\nendobj\n' +
    '3 0 obj\n<< /Type /Page >>\nendobj\n';
  let pdf = header;
  let previous = pdf.length;
  pdf += table(previous, '', '/Root 1 0 R');
  for (let section = 1; section <= 1024; section += 1) {
    const offset = pdf.length;
    pdf += table(offset, '', `/Prev ${previous}`);
    previous = offset;
  }
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(/Tope de secciones xref/);
});

test('no acepta una reparación parcial al agotar los candidatos fallidos', () => {
  let pdf = '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  for (let index = 0; index < 1030; index += 1) {
    pdf += '2 0 obj\n@\nendobj\n';
  }
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(/candidatos fallidos/);
});

test('limita el total de candidatos numéricos al reconstruir la xref', () => {
  let pdf =
    '%PDF-1.7\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Length 999999 0 R >>\nstream\nxy\nendstream\nendobj\n';
  for (let index = 0; index <= MAX_INDIRECT_NUMBER_CANDIDATES; index += 1) {
    pdf += `${index + 3} 0 obj\n1\nendobj\n`;
  }
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(PdfUnrecoverableError);
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(/Tope de candidatos numéricos/);
});

test('limita los candidatos numéricos duplicados de una misma clave al reconstruir', () => {
  let pdf = '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  for (let index = 0; index <= MAX_INDIRECT_NUMBER_CANDIDATES_PER_KEY; index += 1) {
    pdf += '5 0 obj\n1\nendobj\n';
  }
  pdf += '6 0 obj\n<< /Length 5 0 R >>\nstream\nxy\nendstream\nendobj\n';
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(PdfUnrecoverableError);
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(/duplicados/);
});

test('no acepta una reparación parcial si un stream no tiene cierre al reconstruir', () => {
  const pdf =
    '%PDF-1.7\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Length 2 >>\nstream\nabc\nendobj\n';
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(PdfError);
});

test('no elige un catálogo obsoleto redefinido como no catálogo al reconstruir', () => {
  const objects = new Map<number, string>([
    [1, '<< /Type /Catalog /Pages 3 0 R >>'],
    [2, '<< /Type /Catalog /Pages 5 0 R >>'],
    [3, '<< /Type /Pages /Kids [4 0 R] /Count 1 >>'],
    [4, '<< /Type /Page /MediaBox [0 0 120 340] >>'],
    [5, '<< /Type /Pages /Kids [6 0 R] /Count 1 >>'],
    [6, '<< /Type /Page /MediaBox [0 0 999 999] >>'],
  ]);
  const base = decoder.decode(buildClassicPdf(objects, '/Root 1 0 R'));
  const cut = base.indexOf('xref\n');
  expect(cut).toBeGreaterThan(0);
  const damaged = encoder.encode(`${base.slice(0, cut)}2 0 obj\n<< /Type /NotCatalog >>\nendobj\n`);
  expectSinglePage(CosDocument.open(damaged));
});

test.each([
  ['antes', true],
  ['después', false],
])(
  'resuelve /Length indirecto con el objeto de longitud %s del stream al reconstruir',
  (_name, lengthBeforeStream) => {
    const fake = encoder.encode(
      '\nendstream\nendobj\n' +
        '5 0 obj\n2\nendobj\n' +
        '9 0 obj\n<< /Type /Catalog /Pages 10 0 R >>\nendobj\n' +
        '11 0 obj\n<< /Type /Page /MediaBox [0 0 777 777] >>\nendobj\n',
    );
    const objects = pageObjects();
    if (lengthBeforeStream) objects.set(5, String(fake.length));
    objects.set(6, 'stream');
    const fixtures = new Map<number, PdfFixture>();
    for (const [number, value] of objects) {
      if (number === 6) {
        fixtures.set(6, { data: fake, dictionary: '/Length 5 0 R' });
      } else {
        fixtures.set(number, value);
      }
    }
    if (!lengthBeforeStream) fixtures.set(5, String(fake.length));
    const base = buildClassicPdf(fixtures, '/Root 1 0 R');
    const cut = indexOfBytes(base, 'xref\n');
    expect(cut).toBeGreaterThan(0);
    const document = CosDocument.open(base.subarray(0, cut));
    const stream = document.resolve(reference(6));
    expect(typeof stream).toBe('object');
    if (typeof stream === 'object' && stream?.kind === 'stream') {
      expect(document.readStream(stream)).toEqual(fake);
    }
    expect(document.resolve(reference(5))).toBe(fake.length);
    expect(document.resolve(reference(9))).toBeNull();
    expectSinglePage(document);
  },
);

test('no oculta un tráiler truncado con /Encrypt sin cerrar al reconstruir', () => {
  const base = decoder.decode(buildClassicPdf(pageObjects(), '/Root 1 0 R'));
  const cut = base.indexOf('xref\n');
  expect(cut).toBeGreaterThan(0);
  const damaged = encoder.encode(
    `${base.slice(0, cut)}trailer\n<< /Size 4 /Root 1 0 R /Encrypt 9 0 R\n%%EOF\n`,
  );
  expect(() => CosDocument.open(damaged)).toThrow(/documentos cifrados/);
});

test('rechaza reconstrucción ambigua si un stream sin cierre exacto encuentra otro stream', () => {
  const pdf =
    '%PDF-1.7\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
    '3 0 obj\n<< /Type /Page /MediaBox [0 0 120 340] >>\nendobj\n' +
    '4 0 obj\n<< /Length 2 >>\nstream\nabc\n' +
    '5 0 obj\n<< /Length 3 >>\nstream\nxyz\nendstream\nendobj\n';
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(PdfError);
});

test('no acepta como longitud indirecta un número falso dentro de otro stream', () => {
  const fakeLength = encoder.encode('relleno\n5 0 obj\n2\nendobj\n');
  const data6 = encoder.encode(
    'ab\nendstream\nendobj\n' +
      '9 0 obj\n<< /Type /Catalog /Pages 10 0 R >>\nendobj\n' +
      '10 0 obj\n<< /Type /Pages /Kids [11 0 R] /Count 1 >>\nendobj\n' +
      '11 0 obj\n<< /Type /Page /MediaBox [0 0 999 999] >>\nendobj\n',
  );
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /MediaBox [0 0 120 340] >>'],
      [4, { data: fakeLength, dictionary: '' }],
      [6, { data: data6, dictionary: '/Length 5 0 R' }],
    ]),
    '/Root 1 0 R',
  );
  const cut = indexOfBytes(bytes, 'xref\n');
  expect(cut).toBeGreaterThan(0);
  expect(() => CosDocument.open(bytes.subarray(0, cut))).toThrow(PdfError);
});

test('no oculta cifrado en un objeto XRef truncado sin cierre al reconstruir', () => {
  const pdf =
    '%PDF-1.7\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '4 0 obj\n<< /Type /XRef /Size 5 /W [1 2 1] /Root 1 0 R /Encrypt 9 0 R\n';
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(/documentos cifrados/);
});

test('no oculta una subsección xref fuera de rango cuando existe un catálogo recuperable', () => {
  const header =
    '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] >>\nendobj\n' +
    '3 0 obj\n<< /Type /Page >>\nendobj\n';
  const pdf = `${header}${table(header.length, '0 1000000000\n', '/Root 1 0 R')}`;
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(/Subsección xref fuera/);
});

test('no oculta el cifrado cuando el tráiler existe pero falta la xref', () => {
  const base = decoder.decode(buildClassicPdf(pageObjects(), '/Root 1 0 R /Encrypt 9 0 R'));
  const cut = base.indexOf('xref\n');
  const damaged = encoder.encode(
    `${base.slice(0, cut - 1)}\ntrailer\n<< /Size 4 /Root 1 0 R /Encrypt 9 0 R >>\n%%EOF\n`,
  );
  expect(() => CosDocument.open(damaged)).toThrow(/documentos cifrados/);
});

test('recuerda el error de una longitud que depende del mismo stream de objetos', () => {
  const bytes = buildCompressedPdf(new Map([[1, '3']]), '', '/Length 1 0 R');
  const document = CosDocument.open(bytes);
  let error: unknown;
  try {
    document.resolve(reference(1));
  } catch (cause) {
    error = cause;
  }
  expect(error).toBeInstanceOf(PdfError);
  expect(() => document.resolve(reference(1))).toThrow(/Ciclo/);
  try {
    document.resolve(reference(1));
  } catch (cause) {
    expect(cause).toBe(error);
  }
  expect(document.resolve(reference(99))).toBeNull();
});

function classicOffset(pdf: string): number {
  return pdf.lastIndexOf('\nxref\n') + 1;
}

function table(offset: number, entries: string, trailer: string): string {
  return `xref\n${entries}trailer\n<< /Size 12 ${trailer} >>\nstartxref\n${offset}\n%%EOF\n`;
}

test('la revisión nueva prevalece, incluidas las entradas libres', () => {
  const base = decoder.decode(
    buildClassicPdf(
      new Map([
        [1, '11'],
        [2, '22'],
        [4, '44'],
      ]),
    ),
  );
  const update = '1 1 obj\n15\nendobj\n';
  const entries = `1 2\n${base.length} 1 n\n0 1 f\n`;
  const pdf =
    base +
    update +
    table(base.length + update.length, entries, `/Prev ${classicOffset(base)} /Root 1 1 R`);
  const document = CosDocument.open(encoder.encode(pdf));
  expect(document.trailer.entries.get('Root')).toEqual(reference(1, 1));
  expect(document.resolve(reference(1, 1))).toBe(15);
  expect(document.resolve(reference(1))).toBeNull();
  expect(document.resolve(reference(2))).toBeNull();
  expect(document.resolve(reference(4))).toBe(44);
});

test('en una revisión híbrida la tabla en uso precede al stream, y el stream a las entradas libres', () => {
  const base = decoder.decode(
    buildClassicPdf(
      new Map([
        [2, '22'],
        [3, '33'],
        [4, '44'],
        [7, '77'],
      ]),
    ),
  );
  const objects =
    '10 0 obj\n<< /Type /ObjStm /N 2 /First 8 /Length 13 >>\nstream\n2 0 3 3 23 34\nendstream\nendobj\n';
  const object = '3 0 obj\n35\nendobj\n';
  const supplementOffset = base.length + objects.length + object.length;
  const data = String.fromCharCode(2, 10, 99, 2, 10, 1);
  const supplement = `11 0 obj\n<< /Type /XRef /Size 12 /W [1 1 1] /Index [2 2] /Length 6 /Prev 999999 >>\nstream\n${data}\nendstream\nendobj\n`;
  const entries = `2 3\n0 1 f\n${base.length + objects.length} 0 n\n0 1 f\n10 1\n${base.length} 0 n\n`;
  const trailer = `/Prev ${classicOffset(base)} /XRefStm ${supplementOffset}`;
  const bytes = encoder.encode(
    base +
      objects +
      object +
      supplement +
      table(supplementOffset + supplement.length, entries, trailer),
  );

  const document = CosDocument.open(bytes);
  expect(document.resolve(reference(2))).toBe(23);
  expect(document.resolve(reference(3))).toBe(35);
  expect(document.resolve(reference(4))).toBeNull();
  expect(document.resolve(reference(7))).toBe(77);
});

test('termina el recorrido cuando /Prev apunta a la misma tabla', () => {
  const header = '%PDF-1.7\n1 0 obj\n43\nendobj\n';
  const pdf = header + table(header.length, '1 1\n9 0 n\n', `/Prev ${header.length}`);
  const document = CosDocument.open(encoder.encode(pdf));
  expect(document.resolve(reference(1))).toBe(43);
});

test('termina un ciclo de dos tablas /Prev y conserva la revisión más nueva', () => {
  const header = '%PDF-1.7\n1 0 obj\n11\nendobj\n2 0 obj\n22\nendobj\n';
  const older = (newer: string) => table(header.length, '1 1\n9 0 n\n', `/Prev ${newer}`);
  const newer = header.length + older('000000').length;
  const pdf =
    header +
    older(String(newer).padStart(6, '0')) +
    table(newer, '1 2\n0 1 f\n27 0 n\n', `/Prev ${header.length}`);
  const document = CosDocument.open(encoder.encode(pdf));
  expect(document.resolve(reference(1))).toBeNull();
  expect(document.resolve(reference(2))).toBe(22);
});

test.each([
  ['ausente', '%PDF-1.7\n%%EOF'],
  ['sin un número', 'startxref\nabc\n%%EOF'],
  ['fuera del fichero', 'startxref\n999999\n%%EOF'],
  ['fuera de los últimos 1024 bytes', `startxref\n0\n%%EOF${' '.repeat(1024)}`],
])('rechaza startxref %s', (_description, pdf) => {
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(PdfError);
});

test('si el último startxref es inválido, informa del error de esa revisión', () => {
  const base = decoder.decode(buildClassicPdf(new Map([[1, '42']])));
  const pdf = encoder.encode(`${base}startxref\nno\n%%EOF\n`);
  expect(() => CosDocument.open(pdf)).toThrow(/Desplazamiento inválido de startxref/);
});

test('al truncar un PDF en cada byte, abre el resultado o lanza solo PdfError', () => {
  for (const build of [buildClassicPdf, buildCompressedPdf]) {
    const bytes = build(
      new Map([
        [1, '2 0 R'],
        [2, '42'],
      ]),
    );
    for (let length = 0; length < bytes.length; length += 1) {
      try {
        CosDocument.open(bytes.subarray(0, length)).resolve(reference(1));
      } catch (error) {
        expect(error).toBeInstanceOf(PdfError);
      }
    }
  }
});

test('rechaza una subsección desmesurada antes de leer sus entradas', () => {
  const pdf = `%PDF-1.7\n${table(9, '0 1000000000\n', '')}`;
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(/Subsección xref fuera/);
});

test('rechaza una cadena que supera las 1024 secciones xref', () => {
  let pdf = '%PDF-1.7\n';
  let previous = pdf.length;
  pdf += table(previous, '', '');
  for (let section = 1; section <= 1024; section += 1) {
    const offset = pdf.length;
    pdf += table(offset, '', `/Prev ${previous}`);
    previous = offset;
  }
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(/Tope de secciones xref/);
});

test.each([
  ['/W [1 2]', /tres anchuras/],
  ['/W [1 9 2]', /fuera de rango en \/W/],
  ['/W [0 0 0]', /suman cero/],
  ['/Index [0]', /pares de enteros/],
  ['/Index [0 -1]', /fuera de rango en \/Index/],
  ['/Index [0 5]', /fuera de rango en \/Index/],
  ['/Size 0', /mayor que cero/],
  ['/Size 8388609', /fuera de rango en \/Size/],
  ['/Size 6 /Index null', /no contiene todas las entradas/],
])('rechaza un stream xref que declara %s', (entries, message) => {
  const pdf = buildCompressedPdf(new Map([[1, '42']]), entries);
  expect(() => CosDocument.open(pdf)).toThrow(message);
});

test('usa el tipo 1 si /W tiene ancho cero para el tipo y lee los campos en orden big endian', () => {
  const header = `%PDF-1.7\n${' '.repeat(270)}`;
  const object = '1 0 obj\n42\nendobj\n';
  const data = String.fromCharCode(0, 0, 1, header.length - 256);
  const offset = header.length + object.length;
  const pdf =
    header +
    object +
    `2 0 obj\n<< /Type /XRef /W [0 2 0] /Size 2 /Length 4 >>\nstream\n${data}\nendstream\nendobj\nstartxref\n${offset}\n%%EOF\n`;
  expect(CosDocument.open(encoder.encode(pdf)).resolve(reference(1))).toBe(42);
});

test('trata un tipo de entrada xref desconocido como un objeto libre', () => {
  const pdf =
    '%PDF-1.7\n2 0 obj\n<< /Type /XRef /W [1 0 0] /Index [1 1] /Size 3 /Length 1 >>\nstream\nx\nendstream\nendobj\nstartxref\n9\n%%EOF\n';
  expect(CosDocument.open(encoder.encode(pdf)).resolve(reference(1))).toBeNull();
});

test('rechaza un campo xref que no se puede representar como entero seguro', () => {
  const data = String.fromCharCode(0x20, 0, 0, 0, 0, 0, 0);
  const pdf = `%PDF-1.7\n2 0 obj\n<< /Type /XRef /W [0 7 0] /Index [1 1] /Size 3 /Length 7 >>\nstream\n${data}\nendstream\nendobj\nstartxref\n9\n%%EOF\n`;
  expect(() => CosDocument.open(encoder.encode(pdf))).toThrow(/fuera de rango/);
});

test('un ciclo entre referencias falla sin impedir otra lectura', () => {
  const bytes = buildClassicPdf(
    new Map([
      [1, '2 0 R'],
      [2, '1 0 R'],
      [3, '42'],
    ]),
  );
  const document = CosDocument.open(bytes);
  expect(() => document.resolve(reference(1))).toThrow(/Ciclo/);
  expect(document.resolve(reference(3))).toBe(42);
  expect(() => document.resolve(reference(2))).toThrow(/Ciclo/);
});

test('limita la profundidad de una cadena de referencias incluso con objetos en caché', () => {
  const objects = new Map<number, string>();
  for (let number = 1; number < 33; number += 1) objects.set(number, `${number + 1} 0 R`);
  objects.set(33, '42');
  const document = CosDocument.open(buildClassicPdf(objects));
  expect(document.resolve(reference(2))).toBe(42);
  expect(() => document.resolve(reference(1))).toThrow(/Profundidad máxima/);
  expect(document.resolve(reference(2))).toBe(42);
});

test('una xref que apunta a otro número de objeto falla solo al resolverlo', () => {
  const base = decoder.decode(
    buildClassicPdf(
      new Map([
        [1, '42'],
        [2, '43'],
      ]),
    ),
  );
  const document = CosDocument.open(encoder.encode(base.replace('1 0 obj', '7 0 obj')));
  expect(() => document.resolve(reference(1))).toThrow(/no coincide/);
  expect(document.resolve(reference(2))).toBe(43);
});

test('rechaza al leer un objeto cuyo desplazamiento está fuera del fichero', () => {
  const pdf = `%PDF-1.7\n${table(9, '1 1\n999999 0 n\n', '')}`;
  const document = CosDocument.open(encoder.encode(pdf));
  expect(() => document.resolve(reference(1))).toThrow(/fuera del fichero/);
});

test('rechaza un documento con diccionario de cifrado inválido', () => {
  const pdf = buildClassicPdf(new Map([[1, 'contenido roto']]), '/Encrypt 1 0 R');
  expect(() => CosDocument.open(pdf)).toThrow(/Diccionario de cifrado/);
});

test('un objeto comprimido roto se analiza bajo demanda y deja disponibles los demás', () => {
  const bytes = buildCompressedPdf(
    new Map([
      [1, 'objeto roto'],
      [2, '42'],
    ]),
  );
  const document = CosDocument.open(bytes);
  expect(document.resolve(reference(2))).toBe(42);
  expect(() => document.resolve(reference(1))).toThrow(PdfError);
  expect(document.resolve(reference(2))).toBe(42);
});

test('resuelve las referencias en los filtros y en sus parámetros en paralelo', () => {
  const row = Uint8Array.of(2, 2, 4);
  const data = deflateSync(deflateSync(row));
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, { data, dictionary: '/Filter 2 0 R /DecodeParms 3 0 R' }],
      [2, '[4 0 R /FlateDecode]'],
      [3, '[null 5 0 R]'],
      [4, '/FlateDecode'],
      [5, '<< /Predictor 6 0 R /Columns 7 0 R >>'],
      [6, '12'],
      [7, '2'],
    ]),
  );
  const document = CosDocument.open(bytes);
  expect(document.readStream(resolveStream(document, 1))).toEqual(Uint8Array.of(2, 4));
});

test('un filtro desconocido produce PdfError al pedir la decodificación', () => {
  const bytes = buildCompressedPdf(new Map([[1, '42']]), '', '/Filter /LZWDecode');
  const document = CosDocument.open(bytes);
  expect(() => document.resolve(reference(1))).toThrow(/filtro no admitido/);
});

test('el decodificador corta la descompresión y conserva la causa del error', () => {
  const entries = new Map<string, PdfObject>([['Filter', { kind: 'name', value: 'FlateDecode' }]]);
  const encoded = deflateSync(new Uint8Array(64));
  let error: unknown;
  try {
    decodeStream(encoded, { kind: 'dictionary', entries }, (value) => value, 16);
  } catch (cause) {
    error = cause;
  }
  expect(error).toBeInstanceOf(PdfError);
  if (error instanceof PdfError) {
    expect(error.cause).toBeInstanceOf(FilterError);
    expect(error.cause).toBeInstanceOf(FilterLimitError);
  }
});

test('rechaza una xref que apunta a mitad del número de un objeto', () => {
  const header = '%PDF-1.7\n21 0 obj\n42\nendobj\n';
  const pdf = header + table(header.length, '1 1\n10 0 n\n', '');
  const document = CosDocument.open(encoder.encode(pdf));
  expect(() => document.resolve(reference(1))).toThrow(PdfError);
});

test('rechaza parámetros de decodificación con un tipo inválido', () => {
  const bytes = buildClassicPdf(
    new Map([[1, { data: Uint8Array.of(42), dictionary: '/DecodeParms 17' }]]),
  );
  const document = CosDocument.open(bytes);
  const stream = resolveStream(document, 1);
  expect(() => document.readStream(stream)).toThrow(PdfError);
});

test.each([
  ['/N 2000', /\/N de stream de objetos fuera de rango/],
  ['/First 2000', /\/First de stream de objetos fuera de rango/],
  ['/N 0', /Sobran datos en la cabecera/],
])('rechaza un stream de objetos que declara %s', (entries, message) => {
  const bytes = buildCompressedPdf(new Map([[1, '42']]), '', entries);
  const document = CosDocument.open(bytes);
  expect(() => document.resolve(reference(1))).toThrow(message);
});

test('rechaza un stream incluido como objeto comprimido', () => {
  const bytes = buildCompressedPdf(new Map([[1, '<< /Length 1 >>\nstream\nx\nendstream']]));
  const document = CosDocument.open(bytes);
  expect(() => document.resolve(reference(1))).toThrow(PdfError);
});
