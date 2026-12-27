import { describe, expect, test } from 'bun:test';
import { HELVETICA } from './field-fixtures.ts';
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

const YELLOW = [255, 255, 0] as const;
const RECT = '/Rect [10 10 90 30]';
const QUAD = '/QuadPoints [10 30 90 30 10 10 90 10]';

function page(annotation: string, extra: Omit<PageSpec, 'page'> = {}): PageSpec {
  return {
    ...extra,
    page: '/Annots [10 0 R]',
    objects: [[10, `<< /Type /Annot ${annotation} >>`], ...(extra.objects ?? [])],
  };
}

function colors(annotation: string, points: readonly (readonly [number, number])[]) {
  const { colorAt } = renderSpec(page(annotation));
  return points.map(([x, y]) => colorAt(x, y));
}

describe('marcado de texto', () => {
  test('un resaltado tiñe su zona sin tapar lo de debajo', () => {
    const { colorAt, problems } = renderSpec(
      page(`/Subtype /Highlight ${RECT} ${QUAD} /C [1 1 0]`, { content: '40 0 20 100 re f' }),
    );
    expect(colorAt(20, 20)).toEqual([...YELLOW]);
    expect(colorAt(50, 20)).toEqual([...BLACK]);
    expect(colorAt(20, 40)).toEqual([...WHITE]);
    expect(problems).toEqual([]);
  });

  test('las /QuadPoints en el orden de la norma tiñen la misma zona', () => {
    const quad = '/QuadPoints [10 10 90 10 90 30 10 30]';
    expect(colors(`/Subtype /Highlight ${RECT} ${quad}`, [[50, 20]])).toEqual([[...YELLOW]]);
  });

  test('sin /QuadPoints se tiñe el /Rect', () => {
    expect(colors(`/Subtype /Highlight ${RECT}`, [[50, 20]])).toEqual([[...YELLOW]]);
  });

  test('un /C vacío es transparente', () => {
    expect(colors(`/Subtype /Highlight ${RECT} /C []`, [[50, 20]])).toEqual([[...WHITE]]);
  });

  test.each([
    ['Underline', 10],
    ['StrikeOut', 20],
  ])('%s traza su línea', (subtype, y) => {
    const annotation = `/Subtype /${subtype} ${RECT} ${QUAD} /C [1 0 0]`;
    const [line] = colors(annotation, [[50, y]]);
    expect(line?.[0]).toBe(255);
    expect(line?.[1]).toBeLessThan(128);
    expect(colors(annotation, [[50, 27]])).toEqual([[...WHITE]]);
  });

  test('Squiggly ondula junto a la base', () => {
    const render = renderSpec(page(`/Subtype /Squiggly ${RECT} ${QUAD} /C [1 0 0]`));
    let inked = 0;
    for (let x = 10; x < 90; x += 1) if (render.colorAt(x, 12)[1] !== 255) inked += 1;
    expect(inked).toBeGreaterThan(5);
    expect(render.colorAt(50, 25)).toEqual([...WHITE]);
  });
});

describe('formas', () => {
  test('Square rellena con /IC y traza con /C', () => {
    const annotation = `/Subtype /Square ${RECT} /C [1 0 0] /IC [0 0 1] /BS << /W 4 >>`;
    expect(
      colors(annotation, [
        [11, 20],
        [50, 20],
        [95, 20],
      ]),
    ).toEqual([[...RED], [...BLUE], [...WHITE]]);
  });

  test('Circle deja las esquinas sin pintar', () => {
    const annotation = `/Subtype /Circle ${RECT} /IC [0 0 1]`;
    expect(
      colors(annotation, [
        [11, 11],
        [50, 20],
      ]),
    ).toEqual([[...WHITE], [...BLUE]]);
  });

  test('/CA aplica opacidad', () => {
    const annotation = `/Subtype /Square ${RECT} /IC [0 0 0] /CA 0.5`;
    expect(colors(annotation, [[50, 20]])[0]?.[0]).toBeCloseTo(128, -1);
  });

  test.each([
    [
      '/Subtype /Square /C [0 0 0] /IC [0 0 0] /BS << /W 8 >>',
      [
        [12, 20],
        [16, 20],
        [50, 20],
      ],
    ],
    [
      '/Subtype /Ink /C [0 0 0] /BS << /W 8 >> /InkList [[10 20 90 20] [50 10 50 30]]',
      [
        [30, 20],
        [50, 20],
        [50, 27],
      ],
    ],
  ] as const)('/CA se aplica una sola vez al conjunto: %s', (entries, points) => {
    for (const color of colors(`${entries} ${RECT} /CA 0.5`, points)) {
      expect(color[0]).toBeCloseTo(128, -1);
    }
  });

  test('un resaltado translúcido sigue sin tapar lo de debajo', () => {
    const annotation = `/Subtype /Highlight ${RECT} /C [1 0 0] /CA 0.5`;
    const { colorAt } = renderSpec(page(annotation, { content: '40 0 20 100 re f' }));
    expect(colorAt(50, 20)).toEqual([...BLACK]);
    expect(colorAt(20, 20)[1]).toBeCloseTo(128, -1);
  });

  test('Line traza el segmento y su punta de flecha', () => {
    const annotation =
      '/Subtype /Line /Rect [10 10 90 30] /L [10 20 90 20] /C [1 0 0] /IC [0 0 1] /LE [/None /ClosedArrow] /BS << /W 2 >>';
    expect(
      colors(annotation, [
        [40, 20],
        [81, 21],
        [40, 26],
      ]),
    ).toEqual([[...RED], [...BLUE], [...WHITE]]);
  });

  test.each([
    ['Polygon', [...RED]],
    ['PolyLine', [...WHITE]],
  ])('%s une /Vertices y solo el polígono cierra', (subtype, closing) => {
    const annotation = `/Subtype /${subtype} /Rect [10 10 90 90] /Vertices [10 10 90 10 90 90] /C [1 0 0] /BS << /W 3 >>`;
    expect(
      colors(annotation, [
        [50, 10],
        [50, 50],
      ]),
    ).toEqual([[...RED], closing]);
  });

  test('Ink traza cada lista de /InkList', () => {
    const annotation =
      '/Subtype /Ink /Rect [10 10 90 30] /InkList [[10 15 90 15] [10 25 90 25]] /C [1 0 0] /BS << /W 2 >>';
    expect(
      colors(annotation, [
        [50, 15],
        [50, 25],
        [50, 20],
      ]),
    ).toEqual([[...RED], [...RED], [...WHITE]]);
  });

  test.each([
    ['/C [1 0 0]', [...RED]],
    ['', [...WHITE]],
    ['/C [1 0 0] /Border [0 0 0]', [...WHITE]],
  ])('un enlace solo traza su borde si la norma lo pide: %s', (entries, edge) => {
    const border = entries.includes('/Border') ? entries : `/Border [0 0 2] ${entries}`;
    expect(
      colors(`/Subtype /Link ${RECT} ${border}`, [
        [50, 10],
        [50, 20],
      ]),
    ).toEqual([edge, [...WHITE]]);
  });

  test('un borde de enlace que no cabe en el /Rect no tapa su contenido', () => {
    const annotation = `/Subtype /Link ${RECT} /C [0 0 1] /Border [0 0 112]`;
    expect(
      colors(annotation, [
        [50, 10],
        [50, 20],
      ]),
    ).toEqual([[...BLUE], [...WHITE]]);
  });

  test('una apariencia existente se respeta', () => {
    const annotation = `/Subtype /Square ${RECT} /IC [0 0 1] /AP << /N 11 0 R >>`;
    const { colorAt } = renderSpec(
      page(annotation, { objects: [[11, form('1 0 0 rg 0 0 1 1 re f', '/BBox [0 0 1 1]')]] }),
    );
    expect(colorAt(50, 20)).toEqual([...RED]);
  });
});

describe('texto libre', () => {
  const free = '/Subtype /FreeText /Rect [10 10 90 40] /DA (/F 10 Tf 1 0 0 rg) /Contents (AB)';

  test('dibuja /Contents con la fuente de /DR y conserva el texto', () => {
    const spec = page(`${free} /DR << /Font << /F ${HELVETICA} >> >> /BS << /W 0 >>`);
    expect(
      openPage(spec)
        .pageText(0)
        .glyphs.map((glyph) => glyph.text),
    ).toEqual(['A', 'B']);
    expect(renderSpec(spec).problems).toEqual([]);
  });

  test('/C es el fondo y el borde sale del color del /DA', () => {
    const annotation = `${free} /C [0 0 1] /BS << /W 2 >>`;
    expect(
      colors(annotation, [
        [10, 20],
        [80, 20],
      ]),
    ).toEqual([[...RED], [...BLUE]]);
  });
});

describe('notas y banderas', () => {
  const note = '/Subtype /Text /Rect [10 10 30 30] /C [1 0 0]';

  test('una nota sin apariencia dibuja un icono', () => {
    const { colorAt } = renderSpec(page(note));
    expect(colorAt(14, 23)).toEqual([...RED]);
    expect(colorAt(29, 29)).toEqual([...WHITE]);
  });

  test('el icono de una nota no gira con la página', () => {
    const icon = [11, form('1 0 0 rg 0 0 20 20 re f', '/BBox [0 0 20 20]')] as const;
    const annotation = `${note} /AP << /N 11 0 R >>`;
    const rotated = page(annotation, { objects: [icon] });
    const turned = { ...rotated, page: `${rotated.page} /Rotate 90` };
    const { colorAt } = renderSpec(turned);
    expect(colorAt(35, 85)).toEqual([...RED]);
    expect(colorAt(25, 85)).toEqual([...WHITE]);
    expect(colorAt(15, 15)).toEqual([...WHITE]);
  });

  test('el icono generado tampoco gira con la página', () => {
    const spec = page(note);
    const { colorAt } = renderSpec({ ...spec, page: `${spec.page} /Rotate 90` });
    expect(colorAt(34, 87)).toEqual([...RED]);
    expect(colorAt(15, 25)).toEqual([...WHITE]);
  });

  test.each([
    ['/Subtype /Raro /F 1', false],
    ['/Subtype /Raro /F 0', true],
    ['/Subtype /Stamp /F 1', true],
  ])('Invisible solo oculta tipos no estándar: %s', (entries, visible) => {
    const spec = page(`${entries} ${RECT} /AP << /N 11 0 R >>`, {
      objects: [[11, form('1 0 0 rg 0 0 1 1 re f', '/BBox [0 0 1 1]')]],
    });
    expect(renderSpec(spec).colorAt(50, 20)).toEqual(visible ? [...RED] : [...WHITE]);
  });
});

describe('límites', () => {
  test('las /QuadPoints están acotadas', () => {
    const quads = '10 30 90 30 10 10 90 10 '.repeat(10_001);
    const annotation = `/Subtype /Highlight ${RECT} /QuadPoints [${quads}]`;
    expect(renderSpec(page(annotation)).problems.join()).toContain('coordenadas');
  });

  test('/InkList está acotada', () => {
    const annotation = `/Subtype /Ink ${RECT} /InkList [${'[10 10] '.repeat(10_001)}]`;
    expect(renderSpec(page(annotation)).problems.join()).toContain('trazos');
  });

  test('/Vertices está acotada', () => {
    const annotation = `/Subtype /Polygon ${RECT} /Vertices [${'1 1 '.repeat(50_001)}]`;
    expect(renderSpec(page(annotation)).problems.join()).toContain('coordenadas');
  });

  test('una anotación desmesurada solo cuesta esa anotación', () => {
    const spec = page(`/Subtype /Square ${RECT} /IC [0 0 1]`, {
      objects: [[12, '<< /Subtype /Square /Rect [0 0 1e30 1e30] /IC [1 0 0] >>']],
    });
    const { colorAt, problems } = renderSpec({ ...spec, page: '/Annots [12 0 R 10 0 R]' });
    expect(colorAt(50, 20)).toEqual([...BLUE]);
    expect(problems.length).toBe(1);
  });
});
