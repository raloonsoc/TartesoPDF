import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { CosDocument } from '../src/cos/document.ts';
import type { PdfReference } from '../src/cos/objects.ts';
import { PdfError, PdfUnrecoverableError } from '../src/cos/pdf-error.ts';
import { openDocument } from '../src/render/open-document.ts';
import { interpretContent } from './content-fixtures.ts';
import { readPages } from './page-list.ts';
import { buildCompressedPdf } from './pdf-builder.ts';

const encoder = new TextEncoder();
const CATALOG = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
const PAGES = '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n';
const PAGE = '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>\nendobj\n';
const HOSTILE_REPETITIONS = 50_000;

function reference(objectNumber: number): PdfReference {
  return { kind: 'reference', objectNumber, generation: 0 };
}

function xrefRow(offset: number): string {
  return `${String(offset).padStart(10, '0')} 00000 n \n`;
}

function offsetsOf(objects: readonly string[], header: string): number[] {
  let offset = header.length;
  return objects.map((object) => {
    const start = offset;
    offset += object.length;
    return start;
  });
}

function classicPdf(objects: readonly string[], firstNumber: number): Uint8Array {
  const header = '%PDF-1.7\n';
  const body = objects.join('');
  const rows = offsetsOf(objects, header).map(xrefRow).join('');
  const table = `xref\n${firstNumber} ${objects.length + 1}\n0000000000 65535 f \n${rows}`;
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  const start = header.length + body.length;
  return encoder.encode(`${header}${body}${table}${trailer}startxref\n${start}\n%%EOF\n`);
}

function xrefStreamPdf(index: string, size: number): Uint8Array {
  const header = '%PDF-1.7\n';
  const body = CATALOG + PAGES + PAGE;
  const row = deflateSync(new Uint8Array([1, 0, 0]));
  const start = header.length + body.length;
  const opening = `${header}${body}4 0 obj\n<< /Type /XRef /Size ${size} /Index [${index}] /W [1 1 1] /Root 1 0 R /Filter /FlateDecode /Length ${row.length} >>\nstream\n`;
  const closing = `\nendstream\nendobj\nstartxref\n${start}\n%%EOF\n`;
  return new Uint8Array([...encoder.encode(opening), ...row, ...encoder.encode(closing)]);
}

function expectOnePage(bytes: Uint8Array): void {
  const pages = readPages(CosDocument.open(bytes));

  expect(pages.map((page) => page.kind)).toEqual(['page']);
}

test('una tabla xref numerada desde 1 con la entrada libre del objeto 0 se lee desde 0', () => {
  expectOnePage(classicPdf([CATALOG, PAGES, PAGE], 1));
});

test('una subsección xref mayor que /Size se resuelve reconstruyendo la xref', () => {
  expectOnePage(xrefStreamPdf('2004 1', 1));
});

test('una subsección xref fuera de los números de objeto posibles sigue siendo irrecuperable', () => {
  expect(() => CosDocument.open(xrefStreamPdf('8388607 2', 8_388_608))).toThrow(
    PdfUnrecoverableError,
  );
});

test.each(['xref\n', 'trailer\n', 'startxref\n', '9 0 obj\nnull\nendobj\n'])(
  'un objeto sin endobj seguido de %p se lee',
  (next) => {
    const document = CosDocument.open(
      classicPdf([CATALOG, PAGES, PAGE, `4 0 obj\n<< /N 7 >>\n${next}`], 0),
    );

    expect(document.resolve(reference(4))).toMatchObject({ kind: 'dictionary' });
  },
);

test('un objeto seguido de otra cosa en lugar de endobj sigue roto', () => {
  const document = CosDocument.open(
    classicPdf([CATALOG, PAGES, PAGE, '4 0 obj\n<< /N 7 >>\n8 9 sobra\n'], 0),
  );

  expect(() => document.resolve(reference(4))).toThrow(PdfError);
});

test('muchos objetos sin endobj dentro de un comentario no disparan el coste', () => {
  const comment = '4 0 obj 0 % '.repeat(HOSTILE_REPETITIONS);
  const bytes = encoder.encode(`%PDF-1.7\n${CATALOG}${PAGES}${PAGE}${comment}\n9 0 obj\n0\n`);

  expectOnePage(bytes);
}, 2000);

test('un número pegado a endobj se lee como número', () => {
  const document = CosDocument.open(classicPdf([CATALOG, PAGES, PAGE, '4 0 obj\n64endobj\n'], 0));

  expect(document.resolve(reference(4))).toBe(64);
});

test('un número enorme pegado a endobj no dispara el coste', () => {
  const digits = '1'.repeat(HOSTILE_REPETITIONS * 20);
  const document = CosDocument.open(
    classicPdf([CATALOG, PAGES, PAGE, `4 0 obj\n${digits}endobj\n`], 0),
  );

  expect(() => document.resolve(reference(4))).toThrow(PdfError);
}, 2000);

test('un fichero con la xref desplazada dibuja su página', () => {
  const rendered = openDocument(classicPdf([CATALOG, PAGES, PAGE], 1)).renderPage(0, 10);

  expect(rendered.problems).toEqual([]);
});

test.each([
  ['un operador', '[(a) 0 Tc -250 (b)] TJ'],
  ['un número mal escrito', '[(a) - (b)] TJ'],
])('%s dentro de un array de TJ no borra el texto', (_, show) => {
  const { recording, report } = interpretContent({
    contents: [`BT /F1 10 Tf ${show} ET 0 0 1 1 re f`],
  });

  expect(recording.fills).toHaveLength(1);
  expect(report.problems.join()).not.toContain('Operandos incorrectos');
});

test('muchos operadores dentro de un array se descartan sin acumular avisos ni elementos', () => {
  const operators = 'Tc '.repeat(HOSTILE_REPETITIONS * 4);

  const { report } = interpretContent({ contents: [`[${operators}] 0 d 0 0 1 1 re S`] });

  expect(report.problems.length).toBeLessThanOrEqual(100);
}, 2000);

function pdfWithOffsets(objects: readonly string[], gap: string, shift: number): Uint8Array {
  const header = `%PDF-1.7\n%${gap}`;
  const body = objects.join('');
  const rows = offsetsOf(objects, header)
    .map((offset, index) => xrefRow(index === 0 ? offset + shift : offset))
    .join('');
  const table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}`;
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  const start = header.length + body.length;
  return encoder.encode(`${header}${body}${table}${trailer}startxref\n${start}\n%%EOF\n`);
}

test('un objeto pegado al final de un comentario se lee en su desplazamiento', () => {
  expectOnePage(pdfWithOffsets([CATALOG, PAGES, PAGE], 'binario', 0));
});

test('un desplazamiento que apunta al salto de línea anterior al objeto se admite', () => {
  expectOnePage(pdfWithOffsets([CATALOG, PAGES, PAGE], '\r\n\r\n', -2));
});

test.each([
  ['un número cortado por la mitad', 'binario 1', 0],
  ['un tramo largo de espacios', ' '.repeat(100), -100],
])('un desplazamiento que apunta a %s no se admite', (_, gap, shift) => {
  const objects = ['4 0 obj\n7\nendobj\n', CATALOG, PAGES, PAGE];
  const bytes = pdfWithOffsets(objects, gap, shift);
  const document = CosDocument.open(bytes);

  expect(() => document.resolve(reference(1))).toThrow(PdfError);
});

function compressedCatalogPdf(catalog: string): Uint8Array {
  return buildCompressedPdf(
    new Map([
      [1, catalog],
      [2, '<< /Type /Pages /Count 1 /Kids [3 0 R] >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>'],
    ]),
    '/Root 1 0 R',
  );
}

test('un endobj de sobra en un objeto comprimido no impide abrir el documento', () => {
  expectOnePage(compressedCatalogPdf('<< /Type /Catalog /Pages 2 0 R >>\nendobj'));
});

test('otros restos en un objeto comprimido siguen siendo un error', () => {
  const document = CosDocument.open(compressedCatalogPdf('<< /Pages 2 0 R >>\nendobj sobra'));

  expect(() => document.resolve(reference(1))).toThrow(PdfError);
});
