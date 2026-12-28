import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { CosDocument } from '../src/cos/document.ts';
import type { PdfDictionary, PdfObject } from '../src/cos/objects.ts';
import { type Page, readPageTree } from '../src/cos/page-tree.ts';
import { readPages } from './page-list.ts';
import { PdfError } from '../src/cos/pdf-error.ts';
import { buildClassicPdf, buildCompressedPdf } from './pdf-builder.ts';

const ROOT = '/Root 1 0 R';
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';

function requireDictionary(value: PdfObject): PdfDictionary {
  if (typeof value === 'object' && value !== null && value.kind === 'dictionary') return value;
  throw new Error('Se esperaba un diccionario');
}

function readClassic(objects: ReadonlyMap<number, string>, trailer = ROOT) {
  return readPages(CosDocument.open(buildClassicPdf(objects, trailer)));
}

test('lee las mismas páginas y atributos en un PDF clásico y en uno comprimido', () => {
  const fixtures = new Map([
    [1, CATALOG],
    [
      2,
      '<< /Type /Pages /Count 99 /Kids 10 0 R /MediaBox [0 0 600 800] /CropBox [10 20 580 780] /Rotate -90 /Resources 9 0 R >>',
    ],
    [3, '<< /Kids [6 0 R 7 0 R] /MediaBox [500 700 0 0] /Rotate 450 >>'],
    [4, '<< /Type /Page /Kids [2 0 R] >>'],
    [5, '<< /ID 5 >>'],
    [6, '<< /Type /Pages /Kids [5 0 R] /CropBox [450 650 -10 -20] /Resources << /ID 6 >> >>'],
    [
      7,
      '<< /Type /Page /MediaBox [8 0 R 10 -30 -40] /CropBox [20 0 -20 -10] /Rotate 45 /Resources [] >>',
    ],
    [8, '30'],
    [9, '<< /ID 9 >>'],
    [10, '[3 0 R 4 0 R 4 0 R]'],
  ]);
  const classic = readClassic(fixtures);
  const compressed = readPages(CosDocument.open(buildCompressedPdf(fixtures, ROOT)));
  expect(compressed).toEqual(classic);

  const rootResources: PdfDictionary = { kind: 'dictionary', entries: new Map([['ID', 9]]) };
  const last: Page = {
    kind: 'page',
    dictionary: {
      kind: 'dictionary',
      entries: new Map<string, PdfObject>([
        ['Type', { kind: 'name', value: 'Page' }],
        ['Kids', { kind: 'array', items: [{ kind: 'reference', objectNumber: 2, generation: 0 }] }],
      ]),
    },
    mediaBox: { left: 0, bottom: 0, right: 600, top: 800 },
    cropBox: { left: 10, bottom: 20, right: 580, top: 780 },
    rotation: 270,
    userUnit: 1,
    resources: rootResources,
  };
  expect(classic).toEqual([
    {
      kind: 'page',
      dictionary: { kind: 'dictionary', entries: new Map([['ID', 5]]) },
      mediaBox: { left: 0, bottom: 0, right: 500, top: 700 },
      cropBox: { left: 0, bottom: 0, right: 450, top: 650 },
      rotation: 90,
      userUnit: 1,
      resources: { kind: 'dictionary', entries: new Map([['ID', 6]]) },
    },
    {
      kind: 'page',
      dictionary: requireDictionary(
        CosDocument.open(buildClassicPdf(fixtures, ROOT)).resolve({
          kind: 'reference',
          objectNumber: 7,
          generation: 0,
        }),
      ),
      mediaBox: { left: -30, bottom: -40, right: 30, top: 10 },
      cropBox: { left: -20, bottom: -10, right: 20, top: 0 },
      rotation: 0,
      userUnit: 1,
      resources: undefined,
    },
    last,
    last,
  ]);
});

function mediaWidths(objects: ReadonlyMap<number, string>): number[] {
  return readClassic(objects).map((page) => (page.kind === 'page' ? page.mediaBox.right : 0));
}

const leaf = (width: number) => `<< /Type /Page /MediaBox [0 0 ${width} 9] >>`;

test.each([
  { name: 'a sí mismo', nodes: ['<< /Kids [4 0 R 2 0 R 5 0 R] >>', '<< /Kids [] >>'] },
  { name: 'a un antecesor', nodes: ['<< /Kids [4 0 R 3 0 R 5 0 R] >>', '<< /Kids [2 0 R] >>'] },
  {
    name: 'a un antecesor por otra referencia',
    nodes: ['<< /Kids [4 0 R 3 0 R 5 0 R] >>', '2 0 R'],
  },
])('un /Kids que apunta $name se salta y conserva las demás páginas', ({ nodes }) => {
  const objects = new Map([
    [1, CATALOG],
    [2, nodes[0] ?? ''],
    [3, nodes[1] ?? ''],
    [4, leaf(1)],
    [5, leaf(2)],
  ]);

  expect(mediaWidths(objects)).toEqual([1, 2]);
});

test('un nodo intermedio repetido sin ciclo se recorre cada vez', () => {
  const objects = new Map([
    [1, CATALOG],
    [2, '<< /Kids [3 0 R 4 0 R 3 0 R] >>'],
    [3, '<< /Kids [5 0 R] >>'],
    [4, leaf(2)],
    [5, leaf(1)],
  ]);

  expect(mediaWidths(objects)).toEqual([1, 2, 1]);
});

test('un árbol que solo tiene ciclos es un error', () => {
  const objects = new Map([
    [1, CATALOG],
    [2, '<< /Kids [3 0 R] >>'],
    [3, '<< /Kids [2 0 R] >>'],
  ]);

  expect(() => readClassic(objects)).toThrow(PdfError);
  expect(() => readClassic(objects)).toThrow('objeto 2');
});

test('recorre cien mil niveles sin agotar la pila', () => {
  const levels = 100_000;
  const objects = new Map([[1, CATALOG]]);
  for (let number = 2; number < levels + 2; number += 1) {
    objects.set(number, `<< /Type /Pages /Kids [${number + 1} 0 R] >>`);
  }
  objects.set(levels + 2, '<< /Type /Page >>');

  expect(readClassic(objects).map((page) => page.kind)).toEqual(['page']);
});

test('conserva la posición de cada hijo roto y sigue leyendo las páginas restantes', () => {
  const pages = readClassic(
    new Map([
      [1, CATALOG],
      [2, '<< /Kids [<< /Type /Page >> 3 0 R 4 0 R 5 0 R 6 0 R 7 0 R 8 0 R << /ID 9 >>] >>'],
      [3, '<< /Truncado'],
      [4, '42'],
      [5, '<< /Type /Pages /Kids 42 >>'],
      [6, '<< /Type /Pages >>'],
      [7, '<< /Type /Page /MediaBox [0 0 3 0 R 200] >>'],
    ]),
  );

  expect(pages.map((page) => page.kind)).toEqual([
    'page',
    'broken',
    'broken',
    'broken',
    'broken',
    'broken',
    'broken',
    'page',
  ]);
  for (const page of pages) {
    if (page.kind === 'broken') expect(page.error).toBeInstanceOf(PdfError);
  }
});

test.each([
  { name: 'falta el catálogo', trailer: '', catalog: CATALOG },
  { name: 'el catálogo no es un diccionario', trailer: ROOT, catalog: '42' },
  { name: 'falta /Pages', trailer: ROOT, catalog: '<< /Type /Catalog >>' },
  { name: '/Pages no es un diccionario', trailer: ROOT, catalog: '<< /Pages 42 >>' },
  { name: 'la raíz del árbol es ilegible', trailer: ROOT, catalog: CATALOG },
])('rechaza el documento cuando $name', ({ trailer, catalog }) => {
  expect(() =>
    readClassic(
      new Map([
        [1, catalog],
        [2, '<< /Truncado'],
      ]),
      trailer,
    ),
  ).toThrow(PdfError);
});

test.each([
  { attributes: '', media: { left: 0, bottom: 0, right: 612, top: 792 } },
  {
    attributes: '/MediaBox [0 0 0 20] /CropBox [null 10 20 30]',
    media: { left: 0, bottom: 0, right: 612, top: 792 },
  },
  {
    attributes: '/MediaBox [0 0 60 80] /CropBox [60 0 90 80]',
    media: { left: 0, bottom: 0, right: 60, top: 80 },
  },
  {
    attributes: '/MediaBox [0 0 60] /CropBox [700 800 900 1000]',
    media: { left: 0, bottom: 0, right: 612, top: 792 },
  },
])('usa cajas válidas por omisión con los atributos $attributes', ({ attributes, media }) => {
  const [page] = readClassic(
    new Map([
      [1, CATALOG],
      [2, `<< /Kids [<< /Type /Page /Rotate -360 ${attributes} >>] >>`],
    ]),
  );
  expect(page).toMatchObject({ kind: 'page', mediaBox: media, cropBox: media, rotation: 0 });
  if (page?.kind === 'page') expect(Object.is(page.rotation, -0)).toBe(false);
});

test.each([
  { name: 'válido', page: '/UserUnit 2', userUnit: 2 },
  { name: 'ausente', page: '', userUnit: 1 },
  { name: 'cero', page: '/UserUnit 0', userUnit: 1 },
  { name: 'negativo', page: '/UserUnit -2', userUnit: 1 },
  { name: 'no numérico', page: '/UserUnit /Dos', userUnit: 1 },
  { name: 'indirecto', page: '/UserUnit 8 0 R', userUnit: 1.5 },
])('lee /UserUnit $name sin heredarlo', ({ page, userUnit }) => {
  const pages = readClassic(
    new Map([
      [1, CATALOG],
      [2, `<< /Type /Pages /Kids [3 0 R] /UserUnit 3 >>`],
      [3, `<< /Type /Page ${page} >>`],
      [8, '1.5'],
    ]),
  );
  expect(pages[0]).toMatchObject({ kind: 'page', userUnit });
});

test('un árbol vacío no tiene páginas aunque /Count indique lo contrario', () => {
  expect(
    readClassic(
      new Map([
        [1, CATALOG],
        [2, '<< /Type /Pages /Kids [] /Count 5 >>'],
      ]),
    ),
  ).toEqual([]);
});

test('resuelve los atributos heredados solo si la hoja los necesita', () => {
  const pages = readClassic(
    new Map([
      [1, CATALOG],
      [2, '<< /Kids [<< /Resources 42 >> << >>] /Resources 3 0 R >>'],
      [3, '3 0 R'],
    ]),
  );
  expect(pages.map((page) => page.kind)).toEqual(['page', 'broken']);
  expect(pages[0]).toMatchObject({ resources: undefined });
  expect(pages[1]).toMatchObject({ error: expect.any(PdfError) });
});

test('las hojas repetidas o ausentes no ocupan memoria cada una', () => {
  const pages = readClassic(
    new Map([
      [1, CATALOG],
      [2, '<< /Kids [3 0 R 3 0 R 9 0 R 9 0 R 4 0 R] /MediaBox [0 0 9 9] >>'],
      [3, '<< /Type /Page >>'],
      [4, '<< /Kids [3 0 R] /MediaBox [0 0 5 5] >>'],
    ]),
  );

  expect(pages[1]).toBe(pages[0]);
  expect(pages[3]).toBe(pages[2]);
  expect(pages[4]).toMatchObject({ mediaBox: { right: 5, top: 5 } });
  expect(pages[0]).toMatchObject({ mediaBox: { right: 9, top: 9 } });
});

test('un ciclo que pasa por un nodo directo de un array indirecto se corta', () => {
  const objects = new Map([
    [1, CATALOG],
    [2, '<< /Kids 3 0 R >>'],
    [3, '[4 0 R << /Kids 3 0 R >> 5 0 R]'],
    [4, leaf(1)],
    [5, leaf(2)],
  ]);

  expect(mediaWidths(objects)).toEqual([1, 1, 2, 2]);
});

test('hereda cada atributo del antecesor más cercano que lo declara', () => {
  const pages = readClassic(
    new Map([
      [1, CATALOG],
      [2, '<< /Kids [3 0 R] /MediaBox [0 0 9 9] /Rotate 90 /Resources << /ID 2 >> >>'],
      [3, '<< /Kids [<< /Kids [4 0 R] /Rotate 180 >>] /MediaBox [0 0 7 7] /Rotate null >>'],
      [4, '<< /Type /Page >>'],
    ]),
  );

  expect(pages[0]).toMatchObject({
    mediaBox: { right: 7 },
    rotation: 180,
    resources: { entries: new Map([['ID', 2]]) },
  });
});

test.each([-1, 0.5, 1, Number.NaN])('no hay página en la posición %d', (index) => {
  const tree = readPageTree(
    CosDocument.open(
      buildClassicPdf(
        new Map([
          [1, CATALOG],
          [2, '<< /Kids [<< >>] >>'],
        ]),
        ROOT,
      ),
    ),
  );

  expect(tree.pageCount).toBe(1);
  expect(tree.page(index)).toBeUndefined();
});

function chainedNodePdf(): Uint8Array {
  const first = 10;
  const last = 40;
  const chain = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const objects = new Map([
    [1, CATALOG],
    [2, `<< /Type /Pages /Kids [${first} 0 R 3 0 R] >>`],
    [3, '<< /Type /Pages /Kids [4 0 R] >>'],
    [4, leaf(7)],
    ...chain.map((number): [number, string] => [
      number,
      number === last ? '3 0 R' : `${number + 1} 0 R`,
    ]),
  ]);
  return buildCompressedPdf(objects, ROOT, '', deflateSync, new Set([1, 2, ...chain]));
}

test('una posición rota en el recorrido no se convierte después en una página en blanco', () => {
  const tree = readPageTree(CosDocument.open(chainedNodePdf()));

  expect(tree.pageCount).toBe(2);
  expect(tree.page(1)).toMatchObject({ kind: 'page', mediaBox: { right: 7 } });
  expect(tree.page(0)).toMatchObject({ kind: 'broken', error: expect.any(PdfError) });
});

test('dos referencias al mismo objeto bajo el mismo nodo dan la misma página', () => {
  const pages = readClassic(
    new Map([
      [1, CATALOG],
      [2, '<< /Kids [3 0 R 4 0 R 5 0 R 6 0 R] >>'],
      [3, leaf(1)],
      [4, '3 0 R'],
      [5, '<< /Type /Pages >>'],
      [6, '5 0 R'],
    ]),
  );

  expect(pages[1]).toBe(pages[0]);
  expect(pages[3]).toEqual(pages[2]);
});

const CHAIN_LEVELS = 20_000;
const CHAIN_FIRST_NODE = 3;
const CHAIN_DECODED_BYTES = 2 * 1024 * 1024;

function compressedChain(deepestKids: string): Uint8Array {
  const objects = new Map([
    [1, CATALOG],
    [
      2,
      `<< /Type /Pages /Count 1 /Kids [${CHAIN_FIRST_NODE} 0 R] /MediaBox [0 0 300 400] /Rotate 90 /Resources << /ID 2 >> >>`,
    ],
  ]);
  const deepest = CHAIN_FIRST_NODE + CHAIN_LEVELS - 1;
  for (let number = CHAIN_FIRST_NODE; number < deepest; number += 1) {
    objects.set(number, `<< /Type /Pages /Count 1 /Kids [${number + 1} 0 R] >>`);
  }
  objects.set(deepest, `<< /Type /Pages /Kids [${deepestKids}] >>`);
  objects.set(deepest + 1, '<< /Type /Page >>');
  return buildCompressedPdf(objects, ROOT);
}

test('una cadena comprimida de miles de niveles conserva los atributos y descomprime una sola vez', () => {
  const bytes = compressedChain(`${CHAIN_FIRST_NODE + CHAIN_LEVELS} 0 R`);
  const document = CosDocument.open(bytes, { maxRetainedBytes: CHAIN_DECODED_BYTES });

  const tree = readPageTree(document);

  expect(tree.pageCount).toBe(1);
  const page = tree.page(0);
  if (page?.kind !== 'page') throw new Error('La página no se pudo leer');
  expect(page.mediaBox).toEqual({ left: 0, bottom: 0, right: 300, top: 400 });
  expect(page.rotation).toBe(90);
  expect(page.resources?.entries.get('ID')).toBe(2);
});

test('un ciclo al final de una cadena comprimida de miles de niveles termina', () => {
  const document = CosDocument.open(compressedChain(`${CHAIN_FIRST_NODE} 0 R`));

  expect(() => readPageTree(document)).toThrow(
    new RegExp(`^El árbol de páginas repite el objeto ${CHAIN_FIRST_NODE}$`),
  );
});

test('indexOf distingue la generación de las referencias', () => {
  const base = buildClassicPdf(
    new Map([
      [1, CATALOG],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] >>'],
      [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
    ]),
    ROOT,
  );
  let text = new TextDecoder().decode(base);
  const offset = text.indexOf('\n3 0 obj\n') + 1;
  text = text.replace('\n3 0 obj\n', '\n3 1 obj\n');
  text = text.replace('/Kids [3 0 R 4 0 R]', '/Kids [3 1 R 4 0 R]');
  const entry = `${String(offset).padStart(10, '0')} 00000 n `;
  const entryIndex = text.indexOf(entry);
  text =
    text.slice(0, entryIndex) +
    entry.replace('00000 n', '00001 n') +
    text.slice(entryIndex + entry.length);
  const document = CosDocument.open(new TextEncoder().encode(text));
  const tree = readPageTree(document);
  expect(tree.pageCount).toBe(2);
  expect(tree.indexOf({ kind: 'reference', objectNumber: 3, generation: 1 })).toBe(0);
  expect(tree.indexOf({ kind: 'reference', objectNumber: 3, generation: 0 })).toBeUndefined();
  expect(tree.indexOf({ kind: 'reference', objectNumber: 4, generation: 0 })).toBe(1);
  expect(tree.page(0)?.kind).toBe('page');
});

test('indexOf limita la tabla densa y usa un mapa para referencias dispersas', () => {
  const count = 250_003;
  const kids = Array.from({ length: count - 3 }, () => '3 0 R').join(' ');
  const tree = readPageTree(
    CosDocument.open(
      buildClassicPdf(
        new Map([
          [1, CATALOG],
          [2, `<< /Type /Pages /Kids [${kids} 4 0 R 3 1 R 8000000 0 R] /Count ${count} >>`],
          [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] >>'],
          [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
        ]),
        ROOT,
      ),
    ),
  );
  expect(tree.pageCount).toBe(count);
  expect(tree.indexOf({ kind: 'reference', objectNumber: 3, generation: 0 })).toBe(count - 4);
  expect(tree.indexOf({ kind: 'reference', objectNumber: 4, generation: 0 })).toBe(count - 3);
  expect(tree.indexOf({ kind: 'reference', objectNumber: 3, generation: 1 })).toBe(count - 2);
  expect(tree.indexOf({ kind: 'reference', objectNumber: 8_000_000, generation: 0 })).toBe(
    count - 1,
  );
  expect(tree.indexOf({ kind: 'reference', objectNumber: 5, generation: 0 })).toBeUndefined();
  expect(tree.page(count - 3)?.kind).toBe('page');
});
