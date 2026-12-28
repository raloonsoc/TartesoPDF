import { describe, expect, test } from 'bun:test';
import { openPage, type PageSpec, renderSpec, stream } from './page-fixtures.ts';

const PADDING = '0 add '.repeat(200);
const RAMP = `{ pop 100 div ${PADDING} dup dup }`;

function shadingPage(program: string, extra = '', domain = '0 100 0 100'): PageSpec {
  return {
    content: `${extra} /S sh`,
    resources: '<< /Shading << /S 5 0 R >> /ExtGState << /G 7 0 R >> >>',
    objects: [
      [5, `<< /ShadingType 1 /ColorSpace /DeviceRGB /Domain [${domain}] /Function 6 0 R >>`],
      [6, stream(program, `/FunctionType 4 /Domain [${domain}] /Range [0 1 0 1 0 1]`)],
      [7, '<< /Type /ExtGState /TR2 8 0 R >>'],
      [8, stream('{ 1 exch sub }', '/FunctionType 4 /Domain [0 1] /Range [0 1]')],
    ],
  };
}

const gray = (value: number): number[] => Array.from({ length: 3 }, () => value);
const level = (column: number): number => Math.round(((column + 0.5) / 100) * 255);

describe('sombreado de función con PostScript compilado', () => {
  test('pinta la rampa que describe la función', () => {
    const { colorAt, problems } = renderSpec(shadingPage(RAMP));
    for (const column of [0, 25, 50, 99]) expect(colorAt(column, 40)).toEqual(gray(level(column)));
    expect(problems).toEqual([]);
  });

  test('deja sin pintar lo que queda fuera de /Domain', () => {
    const { colorAt } = renderSpec(shadingPage(RAMP, '', '0 50 0 100'));
    expect(colorAt(20, 40)).toEqual(gray(level(20)));
    expect(colorAt(70, 40)).toEqual(gray(255));
  });

  test('aplica la función de transferencia a cada fila', () => {
    const { colorAt } = renderSpec(shadingPage(RAMP, '/G gs'));
    expect(colorAt(25, 40)).toEqual(gray(255 - level(25)));
  });

  test('pinta igual bajo un recorte que no es rectangular', () => {
    const clip = '0 0 m 100 0 l 0 100 l h W n';
    const { colorAt } = renderSpec(shadingPage(RAMP, clip));
    expect(colorAt(20, 20)).toEqual(gray(level(20)));
    expect(colorAt(80, 80)).toEqual(gray(255));
  });

  test('carga trabajo por cada evaluación compilada', () => {
    const rounds = '1.0001 mul 0.5 add '.repeat(5000);
    const document = openPage(shadingPage(`{ pop ${rounds} dup dup }`), {
      page: { maxWork: 1_000_000 },
    });
    const result = document.renderPage(0, 100);
    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  });

  test('corta la evaluación cuando vence el plazo de la página', () => {
    const rounds = '1.0001 mul 0.5 add '.repeat(20_000);
    let now = 0;
    const document = openPage(shadingPage(`{ pop ${rounds} dup dup }`), {
      page: {
        maxMilliseconds: 10,
        now: () => {
          now += 1;
          return now;
        },
      },
    });
    const result = document.renderPage(0, 100);
    expect(result.completion).not.toBe('complete');
    expect(result.problems.join(' ')).toContain('tiempo');
  });
});

describe('plazo alargado de una página con funciones larguísimas', () => {
  const LONG = `{ pop ${'1.0001 mul 0.5 add '.repeat(20_000)} dup dup }`;

  test('termina la función que no cabe en el plazo base', () => {
    const document = openPage(shadingPage(LONG), {
      parallel: false,
      page: { maxMilliseconds: 100, maxFunctionMilliseconds: 60_000 },
    });

    expect(document.renderPage(0, 100).completion).toEqual({ kind: 'complete' });
  }, 30_000);

  test('sin pedir el plazo largo, la corta', () => {
    const document = openPage(shadingPage(LONG), {
      parallel: false,
      page: { maxMilliseconds: 100 },
    });

    expect(document.renderPage(0, 100).completion).toEqual({ kind: 'partial', exhausted: 'time' });
  });
});

describe('detalle de un píxel dentro de una zona lisa', () => {
  const padding = '0 add '.repeat(6000);
  const onePixel = 'floor 57 sub dup mul exch floor 42 sub dup mul add';
  const straight = `{ ${onePixel} ${padding} dup dup }`;
  const branched = `{ ${onePixel} 0 eq { 0 } { 1 } ifelse ${padding} dup dup }`;

  test.each([
    ['en línea recta', straight],
    ['con una rama', branched],
  ])('no desaparece con una función larga %s', (_name, program) => {
    const { colorAt } = renderSpec(shadingPage(program));
    const dark: [number, number][] = [];
    for (let column = 0; column < 100; column++) {
      for (let row = 0; row < 100; row++) {
        if (colorAt(column, row)[0] !== 255) dark.push([column, row]);
      }
    }

    expect(dark).toEqual([[42, 57]]);
  });
});
