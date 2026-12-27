import { describe, expect, test } from 'bun:test';
import { FIELD_RECT, glyphsOf, renderField, textField, textOf } from './field-fixtures.ts';
import { form, stream, WHITE } from './page-fixtures.ts';

type Render = ReturnType<typeof renderField>;

const BOX = '[10 10 30 30]';
const RED = [255, 0, 0] as const;
const SELECTED = [153, 193, 218] as const;

function marked(render: Render, left = 12): boolean {
  for (let x = left; x < left + 16; x += 1) {
    for (let y = 12; y < 28; y += 1) {
      if (render.colorAt(x, y).some((channel, index) => channel !== WHITE[index])) return true;
    }
  }
  return false;
}

function pair(parent: string) {
  return {
    widget: `/Parent 12 0 R /Rect ${BOX}`,
    page: '',
    objects: [
      [12, `<< /FT /Btn ${parent} /Kids [10 0 R 13 0 R] >>`],
      [13, '<< /Subtype /Widget /Parent 12 0 R /Rect [50 10 70 30] >>'],
    ] as const,
  };
}

function markedPair(parent: string): readonly boolean[] {
  const spec = pair(parent);
  const render = renderField({ ...spec, page: '/Annots [10 0 R 13 0 R]' });
  return [marked(render), marked(render, 52)];
}

describe('botones sin apariencia ni /AS', () => {
  test.each([
    ['/Ff 32768 /Opt [(1) (0)] /V /1', [false, true]],
    ['/Ff 32768 /Opt [(A) (B)] /V /1', [false, true]],
    ['/Ff 32768 /V /0', [true, false]],
    ['/Ff 32768 /V /Off', [false, false]],
    ['/Opt [(A) (B)] /V /1', [false, true]],
    ['/V /1', [false, true]],
    ['/V /Yes', [true, true]],
    ['/V /Off', [false, false]],
  ])('/V es el nombre del estado: %s', (parent, expected) => {
    expect(markedPair(parent)).toEqual(expected);
  });

  test('un grupo de opciones con un /V que no es un índice avisa', () => {
    const spec = pair('/Ff 32768 /V /Yes');
    expect(renderField(spec).problems.join()).toContain('qué botón');
  });

  test('un botón ilegible no borra la selección de sus hermanos', () => {
    const render = renderField({
      widget: `/Parent 12 0 R /Rect ${BOX}`,
      objects: [
        [12, '<< /FT /Btn /Ff 32768 /V /0 /Kids [10 0 R 13 0 R] >>'],
        [13, '<< /Subtype /Widget /Rect ['],
      ],
    });
    expect(marked(render)).toBe(true);
    expect(render.problems.join()).toContain('/Kids');
  });

  test('un campo propio bajo un padre no terminal no se cuenta como hermano', () => {
    const spec = {
      widget: `/Parent 12 0 R /T (a) /FT /Btn /V /Yes /Rect ${BOX}`,
      objects: [
        [12, '<< /Kids [10 0 R 13 0 R] >>'],
        [13, '<< /T (b) >>'],
      ] as const,
    };
    expect(marked(renderField(spec))).toBe(true);
  });

  test.each(['()', '( )', '(   )'])('un /CA %s que no deja tinta usa la marca', (caption) => {
    for (const flags of [0, 32768]) {
      const widget = `/FT /Btn /Ff ${flags} /Rect ${BOX} /V /Yes /MK << /CA ${caption} >>`;
      expect(marked(renderField({ widget }))).toBe(true);
    }
  });
});

describe('una apariencia que se respeta', () => {
  const broken = {
    dictionary: '/Filter /FlateDecode',
    data: Uint8Array.of(1, 2, 3),
  };
  const spec = {
    widget: textField('/AP << /N 11 0 R >>', '12 0 R'),
    objects: [
      [11, form('1 0 0 rg 0 0 80 20 re f', '/BBox [0 0 80 20]')],
      [12, broken],
    ] as const,
  };

  test('no depende de que /V se pueda leer', () => {
    const render = renderField(spec);
    expect(render.colorAt(50, 20)).toEqual([...RED]);
    expect(render.problems).toEqual([]);
  });

  test('se conserva con aviso cuando no se puede rehacer', () => {
    const render = renderField({ ...spec, form: '/NeedAppearances true' });
    expect(render.colorAt(50, 20)).toEqual([...RED]);
    expect(render.problems.join()).toContain('rehacer');
  });
});

describe('selección de una lista', () => {
  const pairs = '/Opt [[(a) (Alfa)] [(b) (Beta)]]';
  const repeated =
    '/Opt [[(100) (Option A)] [(200) (Option B)] [(300) (Option C)] [(200) (Option D)]]';

  function selectedRows(entries: string): readonly boolean[] {
    const widget = `/FT /Ch /Rect [10 10 90 60] /DA (/F 10 Tf 0 g) ${entries}`;
    const render = renderField({ widget });
    return [0, 1, 2, 3].map((row) => {
      const color = render.colorAt(80, Math.floor(60 - 11.5 * row - 6));
      return color.every((channel, index) => channel === SELECTED[index]);
    });
  }

  test.each([
    [`${pairs} /V (b)`, [false, true, false, false]],
    [`${pairs} /V (Alfa)`, [true, false, false, false]],
    [`${pairs} /V (Alfa) /I [1]`, [true, false, false, false]],
    [`${pairs} /V (b) /I [0]`, [false, true, false, false]],
    [`${pairs} /I [1]`, [false, false, false, false]],
    [`${repeated} /V (200)`, [false, true, false, false]],
    [`${repeated} /V (200) /I [3]`, [false, false, false, true]],
    [`/Ff 2097152 ${repeated} /V (200)`, [false, true, false, false]],
    [`/Ff 2097152 ${repeated} /V [(200) (200)] /I [1 3]`, [false, true, false, true]],
  ])('manda /V y /I solo desempata: %s', (entries, expected) => {
    expect(selectedRows(entries)).toEqual(expected);
  });

  test.each([
    ['/V (200) /I [3]', 'Option D'],
    ['/V (200)', 'Option B'],
    ['/V (Option C) /I [0]', 'Option C'],
  ])('un desplegable con %s muestra %s', (entries, label) => {
    const widget = `/FT /Ch /Ff 131072 /Rect ${FIELD_RECT} /DA (/F 10 Tf 0 g) ${repeated} ${entries}`;
    expect(textOf({ widget })).toBe(label);
  });
});

test('una Type0 con códigos de un byte usa su propia fuente', () => {
  const cmap = [
    '1 begincodespacerange <00> <FF> endcodespacerange',
    '1 begincidrange <00> <FF> 0 endcidrange',
  ].join('\n');
  const unicode = '2 beginbfchar <01> <0041> <02> <0042> endbfchar';
  const spec = {
    widget: textField(),
    font: '<< /Type /Font /Subtype /Type0 /BaseFont /Uno /Encoding 12 0 R /ToUnicode 13 0 R /DescendantFonts [14 0 R] >>',
    objects: [
      [12, stream(cmap, '/Type /CMap')],
      [13, stream(unicode)],
      [14, '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Uno /DW 500 >>'],
    ] as const,
  };
  expect(glyphsOf(spec).map((glyph) => [glyph.text, glyph.width])).toEqual([
    ['A', 5],
    ['B', 5],
  ]);
});

test('en el /DA manda el último Tf, aunque pida tamaño automático', () => {
  const widget = `/FT /Tx /Rect ${FIELD_RECT} /DA (/F 10 Tf /F 0 Tf 0 g) /V (AB)`;
  expect(glyphsOf({ widget })[0]?.width).toBeCloseTo(9.39, 2);
});

test('un /AcroForm ilegible se avisa', () => {
  const spec = {
    widget: `/FT /Tx /Rect ${FIELD_RECT}`,
    catalog: '/AcroForm 12 0 R',
    objects: [[12, '<< /A']] as const,
  };
  expect(renderField(spec).problems.join()).toContain('/AcroForm');
});
