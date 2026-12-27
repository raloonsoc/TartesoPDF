import { expect, test } from 'bun:test';
import { FIELD_RECT, type FieldSpec, fieldPage } from './field-fixtures.ts';
import { openPage, type PageSpec } from './page-fixtures.ts';

const SMALL_BUDGET = 200_000;
const SHARED_BUDGET = 8_000_000;
const LIST = `/FT /Ch /Rect ${FIELD_RECT} /DA (/F 10 Tf 0 g)`;

function completion(spec: PageSpec, maxWork: number): string {
  return openPage(spec, { page: { maxWork } }).renderPage(0, 100).completion.kind;
}

function widgets(count: number, entries: string, shared: FieldSpec['objects']): PageSpec {
  const numbers = Array.from({ length: count }, (_, index) => index + 100);
  return fieldPage({
    widget: entries,
    page: `/Annots [${numbers.map((number) => `${number} 0 R`).join(' ')}]`,
    objects: [
      ...numbers.map(
        (number) => [number, `<< /Subtype /Widget /Rect ${FIELD_RECT} ${entries} >>`] as const,
      ),
      ...(shared ?? []),
    ],
  });
}

function annotation(entries: string): PageSpec {
  return {
    page: '/Annots [10 0 R]',
    objects: [[10, `<< /Type /Annot /Rect ${FIELD_RECT} ${entries} >>`]],
  };
}

const options = [[12, `[${'(a) '.repeat(10_000)}]`]] as const;

test.each([
  ['/Opt', fieldPage({ widget: `${LIST} /Opt 12 0 R`, objects: options })],
  [
    '/V',
    fieldPage({
      widget: `/FT /Tx /Rect ${FIELD_RECT} /MaxLen 1 /V (${'a'.repeat(30_000)})`,
    }),
  ],
  [
    'un nombre en /V',
    fieldPage({ widget: `/FT /Btn /Rect ${FIELD_RECT} /V /${'1'.repeat(30_000)}` }),
  ],
  [
    '/Kids',
    fieldPage({
      widget: `/Parent 12 0 R /Rect ${FIELD_RECT}`,
      objects: [
        [12, `<< /FT /Btn /Ff 32768 /V /1 /Kids [${'13 0 R '.repeat(10_000)}10 0 R] >>`],
        [13, '<< >>'],
      ],
    }),
  ],
  ['/QuadPoints', annotation(`/Subtype /Highlight /C [] /QuadPoints [${'1 '.repeat(20_000)}]`)],
  ['/Vertices', annotation(`/Subtype /Polygon /C [] /Vertices [${'1 '.repeat(20_000)}]`)],
  ['/InkList', annotation(`/Subtype /Ink /InkList [${'[] '.repeat(10_000)}]`)],
])('el trabajo de la página crece con lo que se recorre de %s', (_name, spec) => {
  expect(completion(spec, SMALL_BUDGET)).toBe('partial');
});

test.each([
  ['lista', `${LIST} /Opt 12 0 R`],
  ['desplegable', `${LIST} /Ff 131072 /Opt 12 0 R /V (a)`],
])('las opciones compartidas de una %s se recorren una vez por página', (_name, entries) => {
  expect(completion(widgets(100, entries, options), SHARED_BUDGET)).toBe('complete');
});
