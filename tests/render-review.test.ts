import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import {
  BLACK,
  form,
  openPage,
  type PageSpec,
  RED,
  renderSpec,
  stream,
  WHITE,
} from './page-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';
import { concatenateBytes, interpretContent } from './content-fixtures.ts';

const SQUARE = '0 0 750 750 re f';
const encoder = new TextEncoder();

function type3Font(extra = '', widths = '1000', matrix = '0.001 0 0 0.001 0 0'): string {
  return `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [${matrix}]
    /CharProcs << /A 20 0 R >> /Encoding << /Differences [65 /A] >>
    /FirstChar 65 /LastChar 65 /Widths [${widths}] ${extra} >>`;
}

function glyphPage(
  procedure: PdfFixture | string,
  content = 'BT /T 40 Tf 10 10 Td (A) Tj ET',
  extra: Omit<PageSpec, 'content'> = {},
  font = type3Font(),
): PageSpec {
  return {
    ...extra,
    content,
    resources: extra.resources ?? '<< /Font << /T 10 0 R >> >>',
    objects: [
      [10, font],
      [20, typeof procedure === 'string' ? stream(procedure) : procedure],
      ...(extra.objects ?? []),
    ],
  };
}

function render(spec: PageSpec, maxWork: number) {
  return openPage(spec, { page: { maxWork } }).renderPage(0, 100);
}

const APPEARANCE = '1 0 0 rg 0 0 10 10 re f';

function annotated(
  annotation: string,
  appearance = form(APPEARANCE, '/BBox [0 0 10 10]'),
  extra: Omit<PageSpec, 'page'> = {},
  page = '',
): PageSpec {
  return {
    ...extra,
    page: `/Annots [10 0 R] ${page}`,
    objects: [[10, `<< /Type /Annot ${annotation} >>`], [11, appearance], ...(extra.objects ?? [])],
  };
}

const STAMP = '/Subtype /Stamp /Rect [10 10 50 30] /AP << /N 11 0 R >>';

function repeatedUsage(references: number, categories = references): PageSpec {
  return {
    content: '/OC /L BDC 10 10 20 20 re f EMC',
    resources: '<< /Properties << /L 11 0 R >> >>',
    catalog: `/OCProperties << /OCGs [11 0 R] /D << /AS [${'12 0 R '.repeat(references)}] >> >>`,
    objects: [
      [11, '<< /Type /OCG /Name (v) /Usage << /View << /ViewState /OFF >> >> >>'],
      [12, `<< /Event /View /Category [${'/Zoom '.repeat(categories)}/View] /OCGs [11 0 R] >>`],
    ],
  };
}

test('/AS repetido no recorre dos veces el mismo diccionario', () => {
  const result = render(repeatedUsage(3000), 4_000_000);
  expect(result.completion).toEqual({ kind: 'complete' });
  expect(result.problems).toEqual([]);
});

test('recorrer /AS se cobra y agotar el presupuesto llega a la página', () => {
  const result = render(repeatedUsage(1, 3000), 100_000);
  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
});

test('agotar el presupuesto dentro de un charproc llega a la página', () => {
  const page = glyphPage(`1000 0 d0 ${'0 0 m '.repeat(2000)}n`);
  expect(render(page, 50_000).completion).toEqual({ kind: 'partial', exhausted: 'work' });
});

test('agotar el presupuesto dentro de una anotación llega a la página', () => {
  const page = annotated(STAMP, form(`${'0 0 m '.repeat(2000)}n`));
  expect(render(page, 50_000).completion).toEqual({ kind: 'partial', exhausted: 'work' });
});

test('una apariencia con /OC apagado no se dibuja', () => {
  const page = annotated(STAMP, form(APPEARANCE, '/BBox [0 0 10 10] /OC 12 0 R'), {
    catalog: '/OCProperties << /OCGs [12 0 R] /D << /OFF [12 0 R] >> >>',
    objects: [[12, '<< /Type /OCG /Name (capa) >>']],
  });
  expect(renderSpec(page).colorAt(20, 20)).toEqual([...WHITE]);
});

test('fuentes con recursos propios comparten el análisis de un charproc', () => {
  const procedure = stream(`1000 0 d0 %${'x'.repeat(200_000)}\n${SQUARE}`);
  const names = Array.from({ length: 20 }, (_, index) => `F${index}`);
  const page = glyphPage(
    procedure,
    `BT ${names.map((name) => `/${name} 10 Tf (A) Tj`).join(' ')} ET`,
    {
      resources: `<< /Font << ${names.map((name, index) => `/${name} ${40 + index} 0 R`).join(' ')} >> >>`,
      objects: names.map((_, index) => [40 + index, type3Font('/Resources << >>')] as const),
    },
  );
  const result = render(page, 8_000_000);
  expect(result.completion).toEqual({ kind: 'complete' });
});

test('un charproc con operandos enormes no se retiene en la caché', () => {
  const array = `[${'1 '.repeat(65_000)}] n\n`;
  const page = glyphPage(`1000 0 d0 ${array.repeat(20)}`, 'BT /T 10 Tf (AAA) Tj ET');
  expect(render(page, 20_000_000).completion).toEqual({ kind: 'partial', exhausted: 'work' });
});

test('dentro de d1 el trazo usa la opacidad de relleno del texto', () => {
  const page = glyphPage(
    '1000 0 0 0 750 750 d1 300 w 0 375 m 750 375 l S',
    '/G gs BT /T 40 Tf 10 10 Td (A) Tj ET',
    { resources: '<< /Font << /T 10 0 R >> /ExtGState << /G << /ca 0.5 /CA 1 >> >> >>' },
  );
  const [red = 0] = renderSpec(page).colorAt(25, 25);
  expect(red).toBeGreaterThan(120);
  expect(red).toBeLessThan(135);
});

test('/Widths se mide en el espacio de /FontMatrix', () => {
  const font = type3Font('', '10', '0.1 0 0 0.1 0 0');
  const page = glyphPage('10 0 d0', 'BT /T 20 Tf 5 5 Td (AA) Tj ET', {}, font);
  expect(openPage(page).pageText(0).glyphs).toEqual([
    { text: 'A', x: 5, y: 5, width: 20, height: 20, angle: 0 },
    { text: 'A', x: 25, y: 5, width: 20, height: 20, angle: 0 },
  ]);
});

test('Tw separa el código 32 de una fuente Type 3', () => {
  const font = `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750]
    /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /space 20 0 R >>
    /Encoding << /Differences [32 /space] >> /FirstChar 32 /LastChar 32 /Widths [1000] >>`;
  const page = glyphPage('1000 0 d0', 'BT /T 10 Tf 7 Tw 5 5 Td (  ) Tj ET', {}, font);
  expect(
    openPage(page)
      .pageText(0)
      .glyphs.map((glyph) => glyph.x),
  ).toEqual([5, 22]);
});

test('un charproc sin recursos usa los del formulario si la página no los tiene', () => {
  const page = glyphPage('1000 0 d0 /S Do', '/X Do', {
    resources: '<< /XObject << /X 30 0 R >> >>',
    objects: [
      [
        30,
        form(
          'BT /T 40 Tf 10 10 Td (A) Tj ET',
          '/BBox [0 0 100 100] /Resources << /Font << /T 10 0 R >> /XObject << /S 31 0 R >> >>',
        ),
      ],
      [31, form(SQUARE, '/BBox [0 0 750 750]')],
    ],
  });
  const { colorAt, problems } = renderSpec(page);
  expect(colorAt(25, 25)).toEqual([...BLACK]);
  expect(problems).toEqual([]);
});

test('una entrada nula y una firma sin área no son problemas', () => {
  const { problems } = renderSpec({
    page: '/Annots [null 99 0 R 10 0 R]',
    objects: [
      [10, '<< /Type /Annot /Subtype /Widget /Rect [0 0 0 0] /AP << /N 11 0 R >> >>'],
      [11, form('', '/BBox [0 0 0 0]')],
    ],
  });
  expect(problems).toEqual([]);
});

test('las imágenes en línea de un formulario no gastan la caché desde un charproc', () => {
  const data = deflateSync(new Uint8Array(1_000_000));
  const inline = concatenateBytes(
    encoder.encode('BI /W 1000 /H 1000 /CS /G /BPC 8 /F /Fl ID '),
    data,
    encoder.encode('\nEI'),
  );
  const image = {
    dictionary:
      '/Subtype /Image /Width 1000 /Height 1000 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',
    data,
  };
  const { recording } = interpretContent({
    contents: `BT /T 1 Tf (${'A'.repeat(44)}) Tj ET /I Do /J Do /I Do`,
    resources: '<< /Font << /T 10 0 R >> /XObject << /I 31 0 R /J 32 0 R >> >>',
    extraObjects: [
      [10, type3Font('/Resources << /XObject << /F 30 0 R >> >>')],
      [20, stream('1000 0 d0 /F Do')],
      [30, { dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 1 1]', data: inline }],
      [31, image],
      [32, image],
    ],
  });
  expect(recording.images).toHaveLength(47);
  expect(recording.images[46]?.image).toBe(recording.images[44]?.image);
});

test('NoRotate mantiene derecha la apariencia y fija su esquina superior izquierda', () => {
  const page = annotated(`${STAMP} /F 16`, undefined, {}, '/Rotate 90');
  const { colorAt } = renderSpec(page);
  expect(colorAt(32, 88)).toEqual([...RED]);
  expect(colorAt(68, 72)).toEqual([...RED]);
  expect(colorAt(20, 60)).toEqual([...WHITE]);
  expect(colorAt(20, 80)).toEqual([...WHITE]);
});
