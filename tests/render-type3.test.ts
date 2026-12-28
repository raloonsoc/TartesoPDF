import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import {
  BLACK,
  BLUE,
  GREEN,
  openPage,
  type PageSpec,
  RED,
  renderSpec,
  stream,
  WHITE,
} from './page-fixtures.ts';

const SQUARE = '0 0 750 750 re f';

function type3Page(
  procs: Readonly<Record<string, string>>,
  content: string,
  font = '',
  extra: Omit<PageSpec, 'content'> = {},
): PageSpec {
  const names = Object.keys(procs);
  const charProcs = names.map((name, index) => `/${name} ${20 + index} 0 R`).join(' ');
  const differences = names.map((name) => `/${name}`).join(' ');
  const fontDictionary = `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750]
    /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${charProcs} >>
    /Encoding << /Differences [65 ${differences}] >>
    /FirstChar 65 /LastChar 68 /Widths [1000 1000 1000 1000] ${font} >>`;
  return {
    ...extra,
    content,
    resources: extra.resources ?? '<< /Font << /T 10 0 R >> >>',
    objects: [
      [10, fontDictionary],
      ...names.map((name, index) => [20 + index, stream(procs[name] ?? '')] as const),
      ...(extra.objects ?? []),
    ],
  };
}

test('un glifo d1 usa el color de relleno del texto y no puede cambiarlo', () => {
  const page = type3Page(
    { A: `1000 0 0 0 750 750 d1 0 1 0 rg 0 1 0 RG ${SQUARE}` },
    '1 0 0 rg BT /T 40 Tf 10 10 Td (A) Tj ET',
  );
  const { colorAt, problems } = renderSpec(page);
  expect(colorAt(25, 25)).toEqual([...RED]);
  expect(problems).toEqual([]);
});

test('un glifo d0 pinta con su propio color', () => {
  const page = type3Page(
    { A: `1000 0 d0 0 1 0 rg ${SQUARE}` },
    '1 0 0 rg BT /T 40 Tf 10 10 Td (A) Tj ET',
  );
  expect(renderSpec(page).colorAt(25, 25)).toEqual([...GREEN]);
});

test('los avances, Tc, Tw, Tz y Ts colocan cada glifo Type 3', () => {
  const page = type3Page(
    { A: `1000 0 0 0 750 750 d1 ${SQUARE}` },
    'BT /T 20 Tf 50 Tz 5 Ts 10 Tc 10 10 Td (AA) Tj ET',
  );
  const { colorAt } = renderSpec(page);
  expect(colorAt(12, 17)).toEqual([...BLACK]);
  expect(colorAt(12, 12)).toEqual([...WHITE]);
  expect(colorAt(20, 17)).toEqual([...WHITE]);
  expect(colorAt(27, 17)).toEqual([...BLACK]);
});

test('el modo de texto 3 no dibuja los glifos Type 3 pero conserva el texto', () => {
  const page = type3Page({ A: `1000 0 d0 ${SQUARE}` }, 'BT /T 40 Tf 3 Tr 10 10 Td (A) Tj ET');
  expect(renderSpec(page).colorAt(25, 25)).toEqual([...WHITE]);
  expect(openPage(page).pageText(0).glyphs).toEqual([
    { text: 'A', x: 10, y: 10, width: 40, height: 40, angle: 0 },
  ]);
});

test('un modo de recorte no vacía el recorte con un glifo Type 3', () => {
  const page = type3Page(
    { A: `1000 0 0 0 750 750 d1 ${SQUARE}` },
    'BT /T 20 Tf 4 Tr 10 10 Td (A) Tj ET 60 60 20 20 re f',
  );
  expect(renderSpec(page).colorAt(70, 70)).toEqual([...BLACK]);
});

test('el texto Type 3 sale con su Unicode y su posición sin duplicar el interior', () => {
  const page = type3Page(
    { A: '1000 0 d0 BT /H 500 Tf (B) Tj ET' },
    'BT /T 10 Tf 20 30 Td (AA) Tj ET',
    '/Resources << /Font << /H 11 0 R >> >>',
    { objects: [[11, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']] },
  );
  expect(openPage(page).pageText(0).glyphs).toEqual([
    { text: 'A', x: 20, y: 30, width: 10, height: 10, angle: 0 },
    { text: 'A', x: 30, y: 30, width: 10, height: 10, angle: 0 },
  ]);
});

test('un charproc usa sus recursos o, si no tiene, los de la página', () => {
  const resources = '<< /Font << /T 10 0 R >> /XObject << /F 30 0 R >> >>';
  const page = type3Page({ A: '1000 0 d0 /F Do' }, 'BT /T 40 Tf 10 10 Td (A) Tj ET', '', {
    resources,
    objects: [[30, stream('0 0 1 rg 0 0 750 750 re f', '/Subtype /Form /BBox [0 0 750 750]')]],
  });
  expect(renderSpec(page).colorAt(25, 25)).toEqual([...BLUE]);
});

test('un glifo d1 pinta una máscara de imagen y no una imagen de color ni un sombreado', () => {
  const mask = 'q 750 0 0 750 0 0 cm BI /W 1 /H 1 /IM true ID \x00 EI Q';
  const color = 'q 750 0 0 750 0 0 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID \x00\xff\x00 EI Q';
  const page = type3Page(
    { A: `1000 0 0 0 750 750 d1 ${mask}`, B: `1000 0 0 0 750 750 d1 ${color} /S sh` },
    '1 0 0 rg BT /T 20 Tf 10 10 Td (AB) Tj ET',
    '/Resources << /Shading << /S 30 0 R >> >>',
    {
      objects: [
        [
          30,
          '<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 1 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [0 0 1] /C1 [0 0 1] /N 1 >> >>',
        ],
      ],
    },
  );
  const { colorAt } = renderSpec(page);
  expect(colorAt(17, 17)).toEqual([...RED]);
  expect(colorAt(37, 17)).toEqual([...WHITE]);
});

test('un glifo d1 pinta con el patrón de relleno del texto', () => {
  const pattern = stream(
    '0 0 1 rg 0 0 10 10 re f',
    '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources << >>',
  );
  const page = type3Page(
    { A: `1000 0 0 0 750 750 d1 ${SQUARE}` },
    '/Pattern cs /P scn BT /T 40 Tf 10 10 Td (A) Tj ET',
    '',
    {
      resources: '<< /Font << /T 10 0 R >> /Pattern << /P 30 0 R >> >>',
      objects: [[30, pattern]],
    },
  );
  expect(renderSpec(page).colorAt(25, 25)).toEqual([...BLUE]);
});

test('una fuente Type 3 que se muestra a sí misma se corta y la página sigue', () => {
  const page = type3Page(
    { A: `1000 0 d0 ${SQUARE} BT /T 500 Tf (A) Tj ET` },
    'BT /T 20 Tf 10 10 Td (A) Tj ET 60 60 20 20 re f',
    '/Resources << /Font << /T 10 0 R >> >>',
  );
  const { colorAt, problems } = renderSpec(page);
  expect(colorAt(17, 17)).toEqual([...BLACK]);
  expect(colorAt(70, 70)).toEqual([...BLACK]);
  expect(problems.some((problem) => problem.includes('Type 3'))).toBe(true);
});

test('un glifo repetido miles de veces se descomprime una sola vez', () => {
  const data = deflateSync(`1000 0 d0 ${'0 0 m '.repeat(1000)}n ${SQUARE}`);
  const page = type3Page({}, `BT /T 1 Tf 10 10 Td (${'A'.repeat(2000)}) Tj ET`, '', {
    objects: [[20, { dictionary: '/Filter /FlateDecode', data }]],
  });
  const font = `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750]
    /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /A 20 0 R >>
    /Encoding << /Differences [65 /A] >> /FirstChar 65 /LastChar 65 /Widths [1] >>`;
  const objects = [[10, font] as const, ...(page.objects ?? []).slice(1)];
  const document = openPage({ ...page, objects }, { page: { maxDecodedBytes: 100_000 } });
  const result = document.renderPage(0, 100);
  expect(result.completion).toEqual({ kind: 'complete' });
  expect(result.problems).toEqual([]);
});

test('el modo de texto 7 dibuja los glifos Type 3, que no aportan recorte', () => {
  const page = type3Page(
    { A: `1000 0 d0 1 0 0 rg ${SQUARE}` },
    'BT /T 40 Tf 7 Tr 10 10 Td (A) Tj ET 60 60 20 20 re f',
  );
  const { colorAt, problems } = renderSpec(page);
  expect(colorAt(25, 25)).toEqual([...RED]);
  expect(colorAt(70, 70)).toEqual([...BLACK]);
  expect(problems).toEqual([]);
});
