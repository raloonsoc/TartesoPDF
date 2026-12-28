import { expect, test } from 'bun:test';
import {
  BLACK,
  BLUE,
  form,
  openPage,
  type PageSpec,
  RED,
  renderSpec,
  WHITE,
} from './page-fixtures.ts';

const APPEARANCE = '1 0 0 rg 0 0 10 10 re f';

function annotated(
  annotation: string,
  extra: Omit<PageSpec, 'page'> = {},
  appearance = form(APPEARANCE, '/BBox [0 0 10 10]'),
): PageSpec {
  return {
    ...extra,
    page: '/Annots [10 0 R]',
    objects: [[10, `<< /Type /Annot ${annotation} >>`], [11, appearance], ...(extra.objects ?? [])],
  };
}

const STAMP = '/Subtype /Stamp /Rect [10 10 50 30] /AP << /N 11 0 R >>';

test('un sello se dibuja ajustado a su /Rect por encima del contenido', () => {
  const { colorAt, problems } = renderSpec(annotated(STAMP, { content: '0 0 100 100 re f' }));
  expect(colorAt(11, 11)).toEqual([...RED]);
  expect(colorAt(48, 28)).toEqual([...RED]);
  expect(colorAt(52, 20)).toEqual([...BLACK]);
  expect(colorAt(20, 32)).toEqual([...BLACK]);
  expect(problems).toEqual([]);
});

test('el /BBox transformado por /Matrix es lo que se ajusta al /Rect', () => {
  const appearance = form(
    `${APPEARANCE} 0 0 1 rg 0 0 5 10 re f`,
    '/BBox [0 0 10 10] /Matrix [0 1 -1 0 0 0]',
  );
  const { colorAt } = renderSpec(annotated(STAMP, {}, appearance));
  expect(colorAt(30, 13)).toEqual([...BLUE]);
  expect(colorAt(30, 27)).toEqual([...RED]);
});

test('el recorte y el estado que deja la página no alcanzan a la anotación', () => {
  const { colorAt } = renderSpec(
    annotated(STAMP, { content: 'q 80 80 5 5 re W n 2 0 0 2 0 0 cm /OC /x BDC' }),
  );
  expect(colorAt(20, 20)).toEqual([...RED]);
});

test.each([
  ['/F 2', false],
  ['/F 32', false],
  ['/F 0', true],
  ['/F 4', true],
])('las banderas %s deciden si se dibuja', (flags, visible) => {
  const { colorAt } = renderSpec(annotated(`${STAMP} ${flags}`));
  expect(colorAt(20, 20)).toEqual(visible ? [...RED] : [...WHITE]);
});

test('un /Popup no se dibuja ni una anotación sin apariencia', () => {
  const popup = renderSpec(annotated('/Subtype /Popup /Rect [10 10 50 30] /AP << /N 11 0 R >>'));
  expect(popup.colorAt(20, 20)).toEqual([...WHITE]);
  const bare = renderSpec(annotated('/Subtype /Square /Rect [10 10 50 30] /C [1 0 0]'));
  expect(bare.colorAt(20, 20)).toEqual([...WHITE]);
});

test('/AS elige el estado de un campo de formulario', () => {
  const widget = '/Subtype /Widget /FT /Btn /Rect [10 10 50 30] /AP << /N << /On 11 0 R >> >>';
  expect(renderSpec(annotated(`${widget} /AS /On`)).colorAt(20, 20)).toEqual([...RED]);
  expect(renderSpec(annotated(`${widget} /AS /Off`)).colorAt(20, 20)).toEqual([...WHITE]);
});

test('una anotación en una capa apagada no se dibuja', () => {
  const { colorAt } = renderSpec(
    annotated(`${STAMP} /OC 12 0 R`, {
      catalog: '/OCProperties << /OCGs [12 0 R] /D << /OFF [12 0 R] >> >>',
      objects: [[12, '<< /Type /OCG /Name (capa) >>']],
    }),
  );
  expect(colorAt(20, 20)).toEqual([...WHITE]);
});

test('una anotación rota solo cuesta esa anotación', () => {
  const { colorAt, problems } = renderSpec({
    page: '/Annots [10 0 R 12 0 R 13 0 R]',
    objects: [
      [10, '<< /Type /Annot /Subtype /Stamp /AP << /N 11 0 R >> >>'],
      [11, form(APPEARANCE, '/BBox [0 0 10 10]')],
      [12, '<< /Type /Annot /Subtype /Stamp /Rect [60 60 80 80] /AP << /N 14 0 R >> >>'],
      [13, `<< /Type /Annot ${STAMP} >>`],
      [14, form(APPEARANCE, '')],
    ],
  });
  expect(colorAt(20, 20)).toEqual([...RED]);
  expect(problems.length).toBe(2);
});

test('el texto de una apariencia se puede buscar en su posición', () => {
  const appearance = form(
    'BT /F 10 Tf 0 0 Td (A) Tj ET',
    '/BBox [0 0 40 20] /Resources << /Font << /F 12 0 R >> >>',
  );
  const spec = annotated(
    STAMP,
    {
      objects: [
        [12, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'],
      ],
    },
    appearance,
  );
  expect(openPage(spec).pageText(0).glyphs).toEqual([
    { text: 'A', x: 10, y: 10, width: 6, height: 10, angle: 0 },
  ]);
});

test('el número de anotaciones por página está acotado', () => {
  const annotations = '10 0 R '.repeat(10_001);
  const { problems } = renderSpec({
    page: `/Annots [${annotations}]`,
    objects: [[10, '<< /Type /Annot /Subtype /Text /Rect [0 0 1 1] >>']],
  });
  expect(problems.some((problem) => problem.includes('anotaciones'))).toBe(true);
});
