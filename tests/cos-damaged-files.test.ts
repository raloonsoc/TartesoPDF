import { expect, spyOn, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { CosDocument } from '../src/cos/document.ts';
import { Lexer } from '../src/cos/lexer.ts';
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
const HELVETICA_RESOURCES =
  '<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>';

function reference(objectNumber: number): PdfReference {
  return { kind: 'reference', objectNumber, generation: 0 };
}

function xrefRow(offset: number): string {
  return `${String(offset).padStart(10, '0')} 00000 n \n`;
}

function latin1(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'latin1'));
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

test('una subsección xref fuera de los números de objeto posibles se resuelve reconstruyendo la xref', () => {
  expectOnePage(xrefStreamPdf('8388607 2', 8_388_608));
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
    contents: [`BT /F1 10 Tf ${show} ET`],
    resources: HELVETICA_RESOURCES,
  });

  expect(recording.runs.flatMap((run) => [...run.codes])).toEqual([0x61, 0x62]);
  expect(report.problems.join()).not.toContain('Operandos incorrectos');
});

test('muchos operadores dentro de un array se descartan sin perder sus elementos buenos', () => {
  const operators = 'Tc '.repeat(HOSTILE_REPETITIONS * 4);

  const { recording, report } = interpretContent({
    contents: [`BT /F1 10 Tf [(a) ${operators} (b)] TJ ET`],
    resources: HELVETICA_RESOURCES,
  });

  expect(recording.runs.flatMap((run) => [...run.codes])).toEqual([0x61, 0x62]);
  expect(report.problems.length).toBeLessThanOrEqual(100);
}, 2000);

function pdfWithOffsets(
  objects: readonly string[],
  gap: string,
  shift: number,
  shifted = 0,
): Uint8Array {
  const header = `%PDF-1.7\n${gap}`;
  const body = objects.join('');
  const rows = offsetsOf(objects, header)
    .map((offset, index) => xrefRow(index === shifted ? offset + shift : offset))
    .join('');
  const table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}`;
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  const start = header.length + body.length;
  return latin1(`${header}${body}${table}${trailer}startxref\n${start}\n%%EOF\n`);
}

test('un objeto pegado al final de un comentario se lee en su desplazamiento', () => {
  expectOnePage(pdfWithOffsets([CATALOG, PAGES, PAGE], '%binario', 0));
});

test('un objeto pegado a la marca binaria de la cabecera sin su % se lee', () => {
  expectOnePage(pdfWithOffsets([CATALOG, PAGES, PAGE], '\xee\xd6\xca\xe3', 0));
});

test('un desplazamiento que apunta al salto de línea anterior al objeto se admite', () => {
  expectOnePage(pdfWithOffsets([CATALOG, PAGES, PAGE], '%\r\n\r\n', -2));
});

test('un desplazamiento que apunta al salto de línea que sigue a un endobj se admite', () => {
  expectOnePage(pdfWithOffsets([CATALOG, PAGES, PAGE], '%\n', -1, 1));
});

test.each([
  ['un número cortado por la mitad', '%binario 1', 0],
  ['más finales de línea de los que se saltan', `%${'\n'.repeat(100)}`, -100],
  ['una línea de comentario demasiado larga', `%${'x'.repeat(200)}`, 0],
  ['una segunda línea sin % que no es binaria', 'binario', 0],
  ['bytes altos sin % más allá de la segunda línea', '%x\n\xee\xd6\xca\xe3', 0],
])('un desplazamiento que apunta a %s no se admite', (_, gap, shift) => {
  const document = CosDocument.open(pdfWithOffsets([CATALOG, PAGES, PAGE], gap, shift));

  expect(() => document.resolve(reference(1))).toThrow(PdfError);
});

function pdfWithFakeCatalog(holder: string, fakeStart: string): Uint8Array {
  const header = '%PDF-1.7\n';
  const holding = `4 0 obj\n(${holder}3 0 obj null endobj)\nendobj\n`;
  const objects = [
    holding,
    PAGES.replace('[3 0 R]', '[5 0 R]'),
    CATALOG.replace('1 0 obj', '3 0 obj'),
    PAGE.replace('3 0 obj', '5 0 obj'),
  ];
  const [holdingAt = 0, pagesAt = 0, , pageAt = 0] = offsetsOf(objects, header);
  const fakeAt = header.length + holding.indexOf(fakeStart);
  const table = `xref\n0 1\n0000000000 65535 f \n2 4\n${[pagesAt, fakeAt, holdingAt, pageAt].map(xrefRow).join('')}`;
  const body = objects.join('');
  const trailer = 'trailer\n<< /Size 6 /Root 3 0 R >>\n';
  const start = header.length + body.length;
  return latin1(`${header}${body}${table}${trailer}startxref\n${start}\n%%EOF\n`);
}

test.each([
  ['un número pegado a otra palabra', 'x', '3 0 obj'],
  ['el espacio anterior al objeto', ' ', ' 3 0 obj'],
  ['una palabra tras un % que no abre la línea', '50% x', '3 0 obj'],
  ['bytes altos dentro de una cadena', '\n\xee\xd6', '3 0 obj'],
  ['un salto de línea dentro de una cadena', '\n', '\n3 0 obj'],
  ['un comentario aparente dentro de una cadena', '\n%x', '3 0 obj'],
])('un desplazamiento erróneo que cae en %s reconstruye la xref', (_, holder, fakeStart) => {
  const document = openDocument(pdfWithFakeCatalog(holder, fakeStart));

  expect(document.pageCount).toBe(1);
  expect(document.renderPage(0, 10).problems).toEqual([]);
});

function updatedPagePdf(link: 'Prev' | 'XRefStm'): Uint8Array {
  const header = '%PDF-1.7\n';
  const unused = '1 0 obj\n<< /Unused true >>\nendobj\n';
  const page = '2 0 obj\n<< /Type /Page /Parent 3 0 R /MediaBox [0 0 10 10] >>\nendobj\n';
  const pages = '3 0 obj\n<< /Type /Pages /Count 1 /Kids [2 0 R] >>\nendobj\n';
  const catalog = '4 0 obj\n<< /Type /Catalog /Pages 3 0 R >>\nendobj\n';
  const objects = [unused, page, pages, catalog];
  const offsets = offsetsOf(objects, header);
  const base = header + objects.join('');
  const updated = page.replace('0 0 10 10', '0 0 20 20');
  const rows = `1 2\n0000000000 65535 f \n${xrefRow(base.length)}`;
  if (link === 'Prev') {
    const first = `xref\n0 1\n0000000000 65535 f \n1 4\n${offsets.map(xrefRow).join('')}trailer\n<< /Size 5 /Root 4 0 R >>\n`;
    const before = base + first;
    const table = `xref\n1 2\n0000000000 65535 f \n${xrefRow(before.length)}`;
    const trailer = `trailer\n<< /Size 5 /Root 4 0 R /Prev ${base.length} >>\n`;
    const start = before.length + updated.length;
    return encoder.encode(`${before}${updated}${table}${trailer}startxref\n${start}\n%%EOF\n`);
  }
  const supplementAt = base.length + updated.length;
  const supplement =
    '5 0 obj\n<< /Type /XRef /Size 6 /Index [0 1] /W [1 1 1] /Length 3 >>\nstream\n\0\0\0\nendstream\nendobj\n';
  const table = `xref\n${rows}3 2\n${offsets.slice(2).map(xrefRow).join('')}`;
  const trailer = `trailer\n<< /Size 6 /Root 4 0 R /XRefStm ${supplementAt} >>\n`;
  const start = supplementAt + supplement.length;
  return encoder.encode(
    `${base}${updated}${supplement}${table}${trailer}startxref\n${start}\n%%EOF\n`,
  );
}

test.each(['Prev', 'XRefStm'] as const)(
  'una subsección desde 1 que libera el objeto 1 se respeta si el tráiler tiene /%s',
  (link) => {
    const [page] = readPages(CosDocument.open(updatedPagePdf(link)));

    expect(page).toMatchObject({ kind: 'page', mediaBox: { right: 20, top: 20 } });
  },
);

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

function numberedObject(number: number): string {
  return `${number} 0 obj\n${number * 11}\nendobj\n`;
}

const FREE_HEAD = '0000000000 65535 f \n';

function tablePdf(table: (first: string, second: string) => string): Uint8Array {
  const header = '%PDF-1.7\n';
  const objects = [numberedObject(1), numberedObject(2), numberedObject(3)];
  const [first = 0, second = 0] = offsetsOf(objects, header);
  const body = objects.join('');
  const xref = `xref\n${table(xrefRow(first), xrefRow(second))}trailer\n<< /Size 4 >>\n`;
  return latin1(`${header}${body}${xref}startxref\n${header.length + body.length}\n%%EOF\n`);
}

function resolved(bytes: Uint8Array, numbers: readonly number[]): unknown[] {
  const document = CosDocument.open(bytes);
  return numbers.map((number) => document.resolve(reference(number)));
}

test.each([
  ['otra subsección detrás', '3 1\n'],
  ['una subsección del objeto 0 detrás', `0 1\n${FREE_HEAD}3 1\n`],
])('una subsección desde 1 bien numerada no se desplaza con %s', (_, next) => {
  const bytes = tablePdf((_first, second) => {
    const third = xrefRow(9 + numberedObject(1).length + numberedObject(2).length);
    return `1 2\n${FREE_HEAD}${second}${next}${third}`;
  });

  expect(resolved(bytes, [2, 3])).toEqual([22, 33]);
});

test('una subsección desplazada no pisa la que la sigue', () => {
  const bytes = tablePdf((first, second) => `1 2\n${FREE_HEAD}${first}2 1\n${second}`);

  expect(resolved(bytes, [1, 2])).toEqual([11, 22]);
});

test.each([
  ['apunta fuera del fichero', xrefRow(9_999_999)],
  ['no apunta a un objeto', xrefRow(0)],
  ['no existe', FREE_HEAD],
])('una subsección desde 1 no se desplaza si su primera fila en uso %s', (_, row) => {
  const bytes = tablePdf((_first, second) => `1 2\n${FREE_HEAD}${row}2 1\n${second}`);

  expect(resolved(bytes, [0, 2])).toEqual([null, 22]);
});

test('una sola fila que apunta al objeto anterior no desplaza las que están bien', () => {
  const header = '%PDF-1.7\n';
  const objects = [1, 2, 3, 4, 5].map(numberedObject);
  const [first = 0, , third = 0, fourth = 0, fifth = 0] = offsetsOf(objects, header);
  const body = objects.join('');
  const rows = [first, third, fourth, fifth].map(xrefRow).join('');
  const xref = `xref\n1 5\n${FREE_HEAD}${rows}trailer\n<< /Size 6 >>\n`;
  const bytes = latin1(`${header}${body}${xref}startxref\n${header.length + body.length}\n%%EOF\n`);

  expect(resolved(bytes, [3, 4, 5])).toEqual([33, 44, 55]);
});

test('comprobar la numeración de una subsección no recorre todas sus filas', () => {
  const rows = 100_000;
  const bytes = tablePdf(() => `1 ${rows}\n${FREE_HEAD.repeat(rows)}`);
  const reads = spyOn(Lexer.prototype, 'tryReadUnsignedInteger');

  CosDocument.open(bytes);
  const count = reads.mock.calls.length;
  reads.mockRestore();

  expect(count).toBeLessThan(rows * 2 + 100);
});

function streamOf(content: string): Uint8Array {
  return latin1(
    `%PDF-1.7\n${CATALOG}${PAGES}${PAGE}4 0 obj\n<< /Length 3 >>\nstream\n${content}\nendstream\nendobj\n`,
  );
}

test('muchas marcas endstream seguidas de comentarios se recorren una sola vez', () => {
  expectOnePage(streamOf('endstream % '.repeat(HOSTILE_REPETITIONS * 4)));
}, 2000);

test('un endstream dentro de un comentario sigue cerrando su stream', () => {
  const document = CosDocument.open(
    streamOf('a\nendstream % b\n% endstream\nendobj\n5 0 obj\n7\nendobj'),
  );

  expect(document.resolve(reference(5))).toBe(7);
});

test('muchos objetos con una cadena sin cerrar cortan la reconstrucción a tiempo', () => {
  const bytes = streamOf('1 0 obj ('.repeat(HOSTILE_REPETITIONS * 2));

  expect(() => CosDocument.open(bytes)).toThrow(PdfUnrecoverableError);
}, 10_000);
