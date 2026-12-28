import { describe, expect, test } from 'bun:test';
import {
  FIELD_RECT,
  glyphsOf,
  HELVETICA,
  renderField,
  textField,
  textOf,
} from './field-fixtures.ts';
import { form, WHITE } from './page-fixtures.ts';

type Render = ReturnType<typeof renderField>;

function inked(render: Render, left: number, bottom: number, right: number, top: number): number {
  let count = 0;
  for (let x = left; x < right; x += 1) {
    for (let y = bottom; y < top; y += 1) {
      if (render.colorAt(x, y).some((channel, index) => channel !== WHITE[index])) count += 1;
    }
  }
  return count;
}

const OLD_APPEARANCE = [11, form('1 0 0 rg 0 0 80 20 re f', '/BBox [0 0 80 20]')] as const;

describe('campos de texto', () => {
  test('un campo con /V y sin /AP dibuja su valor y conserva el texto', () => {
    const spec = { widget: textField() };
    expect(inked(renderField(spec), 10, 10, 90, 30)).toBeGreaterThan(10);
    expect(glyphsOf(spec)).toEqual([
      { text: 'A', x: 12, y: 17, width: 6, height: 10, angle: 0 },
      { text: 'B', x: 18, y: 17, width: 6, height: 10, angle: 0 },
    ]);
    expect(renderField(spec).problems).toEqual([]);
  });

  test.each([
    ['/NeedAppearances true', 'AB', false],
    ['/NeedAppearances false', '', true],
    ['', '', true],
  ])('con %s decide si se rehace la apariencia existente', (entry, text, old) => {
    const spec = {
      widget: textField('/AP << /N 11 0 R >>'),
      form: entry,
      objects: [OLD_APPEARANCE],
    };
    expect(textOf(spec)).toBe(text);
    expect(renderField(spec).colorAt(80, 20)).toEqual(old ? [255, 0, 0] : [...WHITE]);
  });

  test('sin /V, /NeedAppearances deja la apariencia que haya', () => {
    const widget = `/FT /Tx /Rect ${FIELD_RECT} /DA (/F 10 Tf 0 g) /AP << /N 11 0 R >>`;
    const spec = { widget, form: '/NeedAppearances true', objects: [OLD_APPEARANCE] };
    expect(renderField(spec).colorAt(80, 20)).toEqual([255, 0, 0]);
  });

  test('hereda /FT, /V, /DA y /Q de su campo padre', () => {
    const spec = {
      widget: `/Parent 12 0 R /Rect ${FIELD_RECT}`,
      objects: [[12, '<< /FT /Tx /V (AB) /DA (/F 10 Tf 0 g) /Q 2 /Kids [10 0 R] >>']] as const,
    };
    expect(glyphsOf(spec).map((glyph) => glyph.x)).toEqual([76, 82]);
  });

  test('un ciclo en /Parent no cuelga', () => {
    const spec = {
      widget: `/Parent 12 0 R /Rect ${FIELD_RECT}`,
      objects: [
        [12, '<< /FT /Tx /V (AB) /DA (/F 10 Tf 0 g) /Parent 13 0 R >>'],
        [13, '<< /Parent 12 0 R >>'],
      ] as const,
    };
    expect(textOf(spec)).toBe('AB');
  });

  test.each([
    ['/Q 0', 12],
    ['/Q 1', 44],
    ['/Q 2', 76],
  ])('%s coloca el texto', (quadding, x) => {
    expect(glyphsOf({ widget: textField(quadding) })[0]?.x).toBe(x);
  });

  test('/V admite un stream y UTF-16', () => {
    const spec = {
      widget: textField('', '12 0 R'),
      objects: [
        [12, { dictionary: '', data: Uint8Array.of(0xfe, 0xff, 0, 0x41, 0, 0xf1) }],
      ] as const,
    };
    expect(textOf(spec)).toBe('Añ');
  });

  test('un campo multilínea parte por palabras y por saltos de línea', () => {
    const widget = '/FT /Tx /Ff 4096 /Rect [10 10 50 70] /DA (/F 10 Tf 0 g) /V (AB CD EF\\rGH)';
    const lines = Map.groupBy(glyphsOf({ widget }), (glyph) => glyph.y);
    expect(
      [...lines].map(([y, glyphs]) => [y, glyphs.map((glyph) => glyph.text).join('')]),
    ).toEqual([
      [61, 'AB CD'],
      [49.5, 'EF'],
      [38, 'GH'],
    ]);
  });

  test('un campo comb reparte /MaxLen celdas y corta lo que sobra', () => {
    const glyphs = glyphsOf({ widget: textField('/Ff 16777216 /MaxLen 4', '(ABCDE)') });
    expect(glyphs.map((glyph) => [glyph.text, glyph.x])).toEqual([
      ['A', 17],
      ['B', 37],
      ['C', 57],
      ['D', 77],
    ]);
  });

  test('una contraseña no muestra ni entrega su valor', () => {
    expect(textOf({ widget: textField('/Ff 8192', '(secreto)') })).toBe('*******');
  });

  test.each([
    ['(AB)', 9.39],
    ['(ABCDEFGHIJKLMNOPQRST)', 3.8],
  ])('el tamaño 0 se ajusta al rectángulo: %s', (value, width) => {
    const widget = `/FT /Tx /Rect ${FIELD_RECT} /DA (/F 0 Tf 0 g) /V ${value}`;
    expect(glyphsOf({ widget })[0]?.width).toBeCloseTo(width, 2);
  });

  test('/MK pinta el fondo y el borde', () => {
    const render = renderField({ widget: textField('/MK << /BG [0 0 1] /BC [1 0 0] >>') });
    expect(render.colorAt(10, 20)).toEqual([255, 0, 0]);
    expect(render.colorAt(80, 20)).toEqual([0, 0, 255]);
  });

  test('/BS con estilo subrayado solo traza la línea de abajo', () => {
    const render = renderField({ widget: textField('/MK << /BC [1 0 0] >> /BS << /S /U /W 2 >>') });
    expect(render.colorAt(80, 10)).toEqual([255, 0, 0]);
    expect(render.colorAt(80, 29)).toEqual([...WHITE]);
    expect(render.colorAt(10, 20)).toEqual([...WHITE]);
  });

  test('/MK /R 90 gira el texto dentro del rectángulo', () => {
    const widget = '/FT /Tx /Rect [10 10 30 90] /DA (/F 10 Tf 0 g) /V (AB) /MK << /R 90 >>';
    expect(glyphsOf({ widget }).map((glyph) => [glyph.x, glyph.y])).toEqual([
      [23, 12],
      [23, 18],
    ]);
  });

  test('una fuente del /DA que no existe se sustituye con aviso', () => {
    const spec = { widget: textField().replace('/F 10', '/Helv 10') };
    expect(textOf(spec)).toBe('AB');
    expect(inked(renderField(spec), 10, 10, 90, 30)).toBeGreaterThan(10);
    expect(renderField(spec).problems.some((problem) => problem.includes('/Helv'))).toBe(true);
  });

  test.each([
    ['(\\376\\377\\004\\024\\004\\021)', 'ДБ'],
    ['(\\376\\377\\145\\345\\147\\054)', '日本'],
  ])('lo que la fuente no puede mostrar se dibuja con una sustituta: %s', (value, text) => {
    const spec = { widget: textField('', value), font: HELVETICA };
    expect(textOf(spec)).toBe(text);
    expect(inked(renderField(spec), 10, 10, 90, 30)).toBeGreaterThan(10);
  });
});

describe('campos de selección', () => {
  const options = '/Opt [[(a) (Alfa)] [(b) (Beta)] [(c) (Gamma)]]';

  test('una lista desplegable muestra el texto de la opción elegida', () => {
    const widget = `/FT /Ch /Ff 131072 /Rect ${FIELD_RECT} /DA (/F 10 Tf 0 g) ${options} /V (b)`;
    expect(textOf({ widget })).toBe('Beta');
  });

  test.each([['/V (c)'], ['/V (c) /I [0]']])(
    'una lista resalta la selección de %s desde /TI',
    (selection) => {
      const widget = `/FT /Ch /Rect [10 10 90 60] /DA (/F 10 Tf 0 g) ${options} /TI 1 ${selection}`;
      const spec = { widget };
      expect(textOf(spec)).toBe('BetaGamma');
      const render = renderField(spec);
      expect(render.colorAt(80, 55)).toEqual([...WHITE]);
      expect(render.colorAt(80, 43)).toEqual([153, 193, 218]);
    },
  );
});

describe('botones', () => {
  const box = '/FT /Btn /Rect [10 10 30 30]';

  test.each([
    ['/V /Yes /AS /Yes', true],
    ['/V /Yes', true],
    ['/V /Off /AS /Off', false],
    ['', false],
  ])('una casilla sin /AP con %s muestra marca: %p', (state, marked) => {
    const render = renderField({ widget: `${box} ${state}` });
    expect(inked(render, 12, 12, 28, 28) > 10).toBe(marked);
  });

  test('sin /AS manda /V para elegir el estado de la apariencia', () => {
    const on = [11, form('1 0 0 rg 0 0 20 20 re f', '/BBox [0 0 20 20]')] as const;
    const widget = `${box} /V /Si /AP << /N << /Si 11 0 R >> >>`;
    expect(renderField({ widget, objects: [on] }).colorAt(20, 20)).toEqual([255, 0, 0]);
    const off = widget.replace('/V /Si', '/V /Off');
    expect(renderField({ widget: off, objects: [on] }).colorAt(20, 20)).toEqual([...WHITE]);
  });

  test('una casilla marcada conserva su apariencia aunque haya /NeedAppearances', () => {
    const on = [11, form('1 0 0 rg 0 0 20 20 re f', '/BBox [0 0 20 20]')] as const;
    const widget = `${box} /V /Si /AS /Si /AP << /N << /Si 11 0 R >> >>`;
    const spec = { widget, form: '/NeedAppearances true', objects: [on] };
    expect(renderField(spec).colorAt(20, 20)).toEqual([255, 0, 0]);
  });

  test.each([
    ['0', true],
    ['1', false],
  ])('en un grupo de opciones sin /AP se marca la de /V %s', (value, marked) => {
    const spec = {
      widget: '/Parent 12 0 R /Rect [10 10 30 30]',
      objects: [
        [12, `<< /FT /Btn /Ff 32768 /V /${value} /Kids [10 0 R 13 0 R] >>`],
        [13, '<< >>'],
      ] as const,
    };
    expect(inked(renderField(spec), 17, 17, 23, 23) > 10).toBe(marked);
  });

  test('un pulsador muestra el rótulo de /MK /CA', () => {
    const widget = '/FT /Btn /Ff 65536 /Rect [10 10 90 30] /DA (/F 10 Tf 0 g) /MK << /CA (Ok) >>';
    expect(glyphsOf({ widget }).map((glyph) => [glyph.text, glyph.x])).toEqual([
      ['O', 44],
      ['k', 50],
    ]);
  });
});
