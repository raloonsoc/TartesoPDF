import { expect, test } from 'bun:test';
import {
  BLACK,
  form,
  openPage,
  type PageSpec,
  renderSpec,
  stream,
  WHITE,
} from './page-fixtures.ts';

const GROUP = '<< /Type /OCG /Name (capa) >>';
const PROPERTIES = '/Properties << /Off 10 0 R /On 11 0 R >>';
const CATALOG = '/OCProperties << /OCGs [10 0 R 11 0 R] /D << /OFF [10 0 R] >> >>';
const LEFT = '10 10 20 20 re f';
const RIGHT = '60 60 20 20 re f';

function layered(content: string, extra: Omit<PageSpec, 'content'> = {}): PageSpec {
  return {
    content,
    catalog: CATALOG,
    resources: `<< ${PROPERTIES} >>`,
    ...extra,
    objects: [[10, GROUP], [11, GROUP], ...(extra.objects ?? [])],
  };
}

test('una capa apagada no se dibuja y una encendida sí', () => {
  const { colorAt, problems } = renderSpec(
    layered(`/OC /Off BDC ${LEFT} EMC /OC /On BDC ${RIGHT} EMC`),
  );
  expect(colorAt(20, 20)).toEqual([...WHITE]);
  expect(colorAt(70, 70)).toEqual([...BLACK]);
  expect(problems).toEqual([]);
});

test('las marcas anidadas no acaban antes de tiempo la capa oculta', () => {
  const content = `/OC /Off BDC /Tag BMC EMC /P <</MCID 0>> BDC /OC /On BDC EMC EMC ${LEFT} EMC EMC ${RIGHT}`;
  const { colorAt } = renderSpec(layered(content));
  expect(colorAt(20, 20)).toEqual([...WHITE]);
  expect(colorAt(70, 70)).toEqual([...BLACK]);
});

test('lo oculto actualiza el estado gráfico y la posición del texto', () => {
  const spec = layered('/OC /Off BDC 1 0 0 rg BT /F 10 Tf 10 50 Td (AB) Tj EMC (C) Tj ET', {
    resources: `<< ${PROPERTIES} /Font << /F 12 0 R >> >>`,
    objects: [
      [12, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'],
    ],
  });
  expect(openPage(spec).pageText(0).glyphs).toEqual([
    { text: 'C', x: 22, y: 50, width: 6, height: 10, angle: 0 },
  ]);
});

test('las marcas abiertas dentro de un formulario se cierran con él', () => {
  const content = `/X Do ${RIGHT}`;
  const { colorAt } = renderSpec(
    layered(content, {
      resources: `<< /XObject << /X 20 0 R >> >>`,
      objects: [[20, form('/OC /Off BDC', `/BBox [0 0 100 100] /Resources << ${PROPERTIES} >>`)]],
    }),
  );
  expect(colorAt(70, 70)).toEqual([...BLACK]);
});

test('un /OC en un XObject de formulario o de imagen lo oculta', () => {
  const image = stream(
    '\x00',
    '/Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /OC 10 0 R',
  );
  const { colorAt } = renderSpec(
    layered('/X Do q 20 0 0 20 60 60 cm /I Do Q', {
      resources: '<< /XObject << /X 20 0 R /I 21 0 R >> >>',
      objects: [
        [20, form(LEFT, '/BBox [0 0 100 100] /OC 10 0 R')],
        [21, image],
      ],
    }),
  );
  expect(colorAt(20, 20)).toEqual([...WHITE]);
  expect(colorAt(70, 70)).toEqual([...WHITE]);
});

test.each([
  ['/P /AllOn /OCGs [10 0 R 11 0 R]', false],
  ['/OCGs [10 0 R 11 0 R]', true],
  ['/P /AnyOff /OCGs [10 0 R 11 0 R]', true],
  ['/P /AllOff /OCGs [10 0 R 11 0 R]', false],
  ['/P /AnyOn /OCGs 10 0 R', false],
  ['/VE [/Not 10 0 R]', true],
  ['/VE [/And 11 0 R [/Or 10 0 R 10 0 R]]', false],
  ['/VE [/Or 10 0 R [/Not [/Not 11 0 R]]]', true],
])('la pertenencia %s decide la visibilidad', (membership, visible) => {
  const { colorAt } = renderSpec(
    layered(`/OC /M BDC ${LEFT} EMC`, {
      resources: '<< /Properties << /M 20 0 R >> >>',
      objects: [[20, `<< /Type /OCMD ${membership} >>`]],
    }),
  );
  expect(colorAt(20, 20)).toEqual(visible ? [...BLACK] : [...WHITE]);
});

test('una expresión /VE que se contiene a sí misma se acota', () => {
  const { colorAt, problems } = renderSpec(
    layered(`/OC /M BDC ${LEFT} EMC`, {
      resources: '<< /Properties << /M 20 0 R >> >>',
      objects: [
        [20, '<< /Type /OCMD /VE 21 0 R >>'],
        [21, '[/Not 21 0 R]'],
      ],
    }),
  );
  expect(colorAt(20, 20)).toEqual([...BLACK]);
  expect(problems.length).toBeGreaterThan(0);
});

test('/BaseState OFF apaga todo lo que no esté en /ON', () => {
  const { colorAt } = renderSpec(
    layered(`/OC /Off BDC ${LEFT} EMC /OC /On BDC ${RIGHT} EMC`, {
      catalog: '/OCProperties << /OCGs [10 0 R 11 0 R] /D << /BaseState /OFF /ON [11 0 R] >> >>',
    }),
  );
  expect(colorAt(20, 20)).toEqual([...WHITE]);
  expect(colorAt(70, 70)).toEqual([...BLACK]);
});

test('/AS con el evento View aplica el estado de uso de cada grupo', () => {
  const { colorAt } = renderSpec(
    layered(`/OC /On BDC ${LEFT} EMC`, {
      catalog:
        '/OCProperties << /OCGs [11 0 R] /D << /AS [<< /Event /View /Category [/View] /OCGs [11 0 R] >>] >> >>',
      objects: [[11, '<< /Type /OCG /Name (v) /Usage << /View << /ViewState /OFF >> >> >>']],
    }),
  );
  expect(colorAt(20, 20)).toEqual([...WHITE]);
});

test('un EMC de más no rompe nada', () => {
  const { colorAt } = renderSpec(layered(`EMC EMC ${LEFT}`));
  expect(colorAt(20, 20)).toEqual([...BLACK]);
});

const DESIGN_GROUP = '<< /Type /OCG /Name (diseño) /Intent /Design >>';

function intentLayered(
  content: string,
  configuration: string,
  extra: Omit<PageSpec, 'content'> = {},
): PageSpec {
  return {
    content,
    catalog: `/OCProperties << /OCGs [10 0 R 11 0 R 12 0 R 13 0 R] /D << /OFF [10 0 R 12 0 R] ${configuration} >> >>`,
    resources: '<< /Properties << /DOff 10 0 R /VOn 11 0 R /VOff 12 0 R /M 20 0 R >> >>',
    ...extra,
    objects: [
      [10, DESIGN_GROUP],
      [11, GROUP],
      [12, GROUP],
      [13, DESIGN_GROUP],
      ...(extra.objects ?? []),
    ],
  };
}

test.each([
  ['sin /Intent', '', true, false],
  ['/View', '/Intent /View', true, false],
  ['/Design', '/Intent /Design', false, true],
  ['la lista [/View /Design]', '/Intent [/View /Design]', false, false],
  ['/All', '/Intent /All', false, false],
  ['la lista vacía', '/Intent []', true, true],
])('con la configuración %s solo ocultan las capas de su intención', (_, intent, design, view) => {
  const content = `/OC /DOff BDC ${LEFT} EMC /OC /VOff BDC ${RIGHT} EMC`;
  const { colorAt, problems } = renderSpec(intentLayered(content, intent));
  expect(colorAt(20, 20)).toEqual(design ? [...BLACK] : [...WHITE]);
  expect(colorAt(70, 70)).toEqual(view ? [...BLACK] : [...WHITE]);
  expect(problems).toEqual([]);
});

test('una capa con varias intenciones oculta si alguna coincide', () => {
  const { colorAt } = renderSpec(
    intentLayered(`/OC /DOff BDC ${LEFT} EMC`, '', {
      objects: [[10, '<< /Type /OCG /Name (dos) /Intent [/Design /View] >>']],
    }),
  );
  expect(colorAt(20, 20)).toEqual([...WHITE]);
});

test.each([
  ['/OCGs [10 0 R]', true],
  ['/P /AnyOff /OCGs [10 0 R 11 0 R]', false],
  ['/P /AllOn /OCGs [10 0 R 11 0 R]', true],
  ['/P /AllOff /OCGs [13 0 R 12 0 R]', true],
  ['/VE [/Not 13 0 R]', true],
  ['/VE [/Not [/And 10 0 R 13 0 R]]', true],
  ['/VE [/And 10 0 R 11 0 R]', true],
  ['/VE [/Or 13 0 R 12 0 R]', false],
])('en la pertenencia %s no cuentan las capas de otra intención', (membership, visible) => {
  const { colorAt, problems } = renderSpec(
    intentLayered(`/OC /M BDC ${LEFT} EMC`, '', {
      objects: [[20, `<< /Type /OCMD ${membership} >>`]],
    }),
  );
  expect(colorAt(20, 20)).toEqual(visible ? [...BLACK] : [...WHITE]);
  expect(problems).toEqual([]);
});
