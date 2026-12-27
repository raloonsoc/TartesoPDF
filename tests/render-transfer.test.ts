import { describe, expect, test } from 'bun:test';
import { BLACK, form, type PageSpec, RED, renderSpec, stream, WHITE } from './page-fixtures.ts';

const CYAN = [0, 255, 255];
const PINK = [255, 127, 127];
const SQUARE = '10 10 60 60 re f';
const INVERT = '<< /FunctionType 2 /Domain [0 1] /C0 [1] /C1 [0] /N 1 >>';
const HALVE = '<< /FunctionType 2 /Domain [0 1] /C0 [0] /C1 [0.5] /N 1 >>';

function transferred(
  content: string,
  state: string = `/TR ${INVERT}`,
  resources = '',
  objects: PageSpec['objects'] = [],
): PageSpec {
  return {
    content,
    resources: `<< /ExtGState << /T << ${state} >> /Half << /ca 0.5 /CA 0.5 >> >> ${resources} >>`,
    objects: objects ?? [],
  };
}

function pixel(spec: PageSpec, x = 40, y = 40): readonly number[] {
  const { colorAt, problems } = renderSpec(spec);
  expect(problems).toEqual([]);
  return colorAt(x, y);
}

describe('la función de transferencia cambia el color dibujado', () => {
  test('de un relleno', () => {
    expect(pixel(transferred(`/T gs 1 0 0 rg ${SQUARE}`))).toEqual(CYAN);
  });

  test('de un trazo', () => {
    expect(pixel(transferred('/T gs 1 0 0 RG 20 w 0 40 m 100 40 l S'))).toEqual(CYAN);
  });

  test('de un texto', () => {
    const spec = transferred(
      '/T gs 1 0 0 rg BT /D 80 Tf 10 10 Td (n) Tj ET',
      undefined,
      '/Font << /D << /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >> >>',
    );
    expect(pixel(spec)).toEqual(CYAN);
  });

  test('de un color CMYK, que recibe ya convertido a la forma aditiva del dispositivo', () => {
    expect(pixel(transferred(`/T gs 0 1 1 0 k ${SQUARE}`))).toEqual(CYAN);
  });

  test('de una imagen', () => {
    const spec = transferred(
      '/T gs q 60 0 0 60 10 10 cm /I Do Q',
      undefined,
      '/XObject << /I 10 0 R >>',
      [
        [
          10,
          stream(
            'ff0000',
            '/Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode',
          ),
        ],
      ],
    );
    expect(pixel(spec)).toEqual(CYAN);
  });

  test('de una plantilla', () => {
    const spec = transferred(
      '/T gs 1 0 0 rg q 60 0 0 60 10 10 cm BI /IM true /W 1 /H 1 /F /AHx ID 00> EI Q',
    );
    expect(pixel(spec)).toEqual(CYAN);
  });

  const AXIAL =
    '/ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [1 0 0] /N 1 >>';

  test('de un sombreado', () => {
    const spec = transferred('/T gs /S sh', undefined, `/Shading << /S << ${AXIAL} >> >>`);
    expect(pixel(spec)).toEqual(CYAN);
  });

  test('de un patrón de sombreado', () => {
    const spec = transferred(
      `/T gs /Pattern cs /P scn ${SQUARE}`,
      undefined,
      `/Pattern << /P << /PatternType 2 /Shading << ${AXIAL} >> >> >>`,
    );
    expect(pixel(spec)).toEqual(CYAN);
  });

  test('de un glifo Type 3, una sola vez', () => {
    const spec = transferred(
      '/T gs 1 0 0 rg BT /F 80 Tf 10 10 Td (A) Tj ET',
      undefined,
      '/Font << /F 10 0 R >>',
      [
        [
          10,
          '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /a 11 0 R >> /Encoding << /Differences [65 /a] >> /FirstChar 65 /LastChar 65 /Widths [750] >>',
        ],
        [11, stream('750 0 0 0 750 750 d1 0 0 750 750 re f')],
      ],
    );
    expect(pixel(spec)).toEqual(CYAN);
  });
});

test('cuatro funciones: rojo, verde y azul por separado, sin usar la de gris', () => {
  const spec = transferred(`/T gs 1 g ${SQUARE}`, `/TR [${INVERT} /Identity ${HALVE} ${INVERT}]`);
  expect(pixel(spec)).toEqual([0, 255, 128]);
});

test.each([
  ['/TR2 manda sobre /TR', `/TR ${HALVE} /TR2 ${INVERT}`, CYAN],
  ['/TR2 /Identity manda sobre /TR', `/TR ${INVERT} /TR2 /Identity`, [...RED]],
  ['/TR /Identity no cambia nada', '/TR /Identity', [...RED]],
])('%s', (_, state, expected) => {
  expect(pixel(transferred(`/T gs 1 0 0 rg ${SQUARE}`, state))).toEqual(expected);
});

test('/TR2 /Default recupera la transferencia inicial de la página', () => {
  const spec: PageSpec = {
    content: `/T gs /D gs 1 0 0 rg ${SQUARE}`,
    resources: `<< /ExtGState << /T << /TR ${INVERT} >> /D << /TR2 /Default >> >> >>`,
  };
  expect(pixel(spec)).toEqual([...RED]);
});

test('Q restaura la transferencia anterior', () => {
  expect(pixel(transferred(`q /T gs Q 1 0 0 rg ${SQUARE}`))).toEqual([...RED]);
});

test('un Form hereda la transferencia y no la saca fuera', () => {
  const inherited = transferred('/T gs /X Do', undefined, '/XObject << /X 10 0 R >>', [
    [10, form(`1 0 0 rg ${SQUARE}`)],
  ]);
  expect(pixel(inherited)).toEqual(CYAN);
  const own = transferred(
    `/X Do 1 0 0 rg 80 80 10 10 re f`,
    undefined,
    '/XObject << /X 10 0 R >>',
    [
      [
        10,
        form(
          `/T gs 1 0 0 rg ${SQUARE}`,
          `/BBox [0 0 100 100] /Resources << /ExtGState << /T << /TR ${INVERT} >> >> >>`,
        ),
      ],
    ],
  );
  expect(pixel(own)).toEqual(CYAN);
  expect(pixel(own, 85, 85)).toEqual([...RED]);
});

describe('con transparencia rige la transferencia inicial (§11.7.5.2)', () => {
  test('en un relleno translúcido', () => {
    expect(pixel(transferred(`/T gs /Half gs 1 0 0 rg ${SQUARE}`))).toEqual(PINK);
  });

  test('dentro de un grupo que se compone translúcido', () => {
    const spec = transferred('/Half gs /X Do', undefined, '/XObject << /X 10 0 R >>', [
      [
        10,
        form(
          `/T gs 1 0 0 rg ${SQUARE}`,
          `/BBox [0 0 100 100] /Group << /S /Transparency >> /Resources << /ExtGState << /T << /TR ${INVERT} >> >> >>`,
        ),
      ],
    ]);
    expect(pixel(spec)).toEqual(PINK);
  });

  test('en una imagen con /SMask', () => {
    const image =
      '/Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter /ASCIIHexDecode /ColorSpace';
    const spec = transferred(
      '/T gs q 60 0 0 60 10 10 cm /I Do Q',
      undefined,
      '/XObject << /I 10 0 R >>',
      [
        [10, stream('ff0000', `${image} /DeviceRGB /SMask 11 0 R`)],
        [11, stream('ff', `${image} /DeviceGray`)],
      ],
    );
    expect(pixel(spec)).toEqual([...RED]);
  });

  test('pero no altera el cálculo de una máscara suave', () => {
    const spec: PageSpec = {
      content: `/M gs 0 g ${SQUARE}`,
      resources: '<< /ExtGState << /M << /SMask << /S /Luminosity /G 10 0 R >> >> >> >>',
      objects: [
        [
          10,
          form(
            '/T gs 1 g 0 0 100 100 re f',
            `/BBox [0 0 100 100] /Group << /S /Transparency /CS /DeviceGray >> /Resources << /ExtGState << /T << /TR ${INVERT} >> >> >>`,
          ),
        ],
      ],
    };
    expect(pixel(spec)).toEqual([...BLACK]);
  });
});

test.each([
  ['de un tipo desconocido', '/TR << /FunctionType 9 >>'],
  ['un array de tres', `/TR [${INVERT} ${INVERT} ${INVERT}]`],
  ['con dos resultados', '/TR2 << /FunctionType 2 /Domain [0 1] /C0 [0 0] /C1 [1 1] /N 1 >>'],
])('una función de transferencia rota (%s) avisa y se ignora', (_, state) => {
  const { colorAt, problems } = renderSpec(transferred(`/T gs 1 0 0 rg ${SQUARE}`, state));
  expect(colorAt(40, 40)).toEqual([...RED]);
  expect(problems.some((problem) => problem.includes('transferencia'))).toBe(true);
  expect(colorAt(90, 90)).toEqual([...WHITE]);
});

test('una plantilla con /SMask conserva su color (§11.7.5.2)', () => {
  const spec = transferred(
    '/T gs 1 0 0 rg q 60 0 0 60 10 10 cm /I Do Q',
    undefined,
    '/XObject << /I 10 0 R >>',
    [
      [
        10,
        stream(
          '00>',
          '/Subtype /Image /Width 1 /Height 1 /ImageMask true /Filter /AHx /SMask 11 0 R',
        ),
      ],
      [
        11,
        stream(
          'ff>',
          '/Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /AHx',
        ),
      ],
    ],
  );
  expect(pixel(spec)).toEqual([...RED]);
});
