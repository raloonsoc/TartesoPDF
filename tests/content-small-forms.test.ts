import { describe, expect, test } from 'bun:test';
import { form, renderSpec } from './page-fixtures.ts';

const DIAMOND = '500 0 m 1000 500 l 500 1000 l 0 500 l h';
const HALF_COVERED = 127;
const TOLERANCE = 6;
const START = 20;
const LENGTH = 20;

function averageOfTiles(content: string, side: number): number {
  const count = LENGTH / side;
  const cells = Array.from({ length: count * count }, (_, index) => {
    const x = START + (index % count) * side;
    const y = START + Math.floor(index / count) * side;
    return `q ${side / 1000} 0 0 ${side / 1000} ${x} ${y} cm /F Do Q`;
  });
  const page = renderSpec({
    content: cells.join('\n'),
    resources: '<< /XObject << /F 10 0 R >> >>',
    objects: [[10, form(content, '/BBox [0 0 1000 1000] /Resources << >>')]],
  });
  let sum = 0;
  for (let index = 0; index < LENGTH * LENGTH; index++) {
    const x = START + (index % LENGTH);
    sum += page.colorAt(x, START + Math.floor(index / LENGTH))[0] ?? 0;
  }
  return sum / (LENGTH * LENGTH);
}

describe('un formulario más pequeño que un píxel', () => {
  test('pinta la misma cantidad de tinta que ampliado', () => {
    const large = averageOfTiles(`0 g ${DIAMOND} f`, 4);
    expect(Math.abs(large - HALF_COVERED)).toBeLessThanOrEqual(TOLERANCE);
    const separate = 255 * (1 - 0.5 / 4) ** 4;
    const small = averageOfTiles(`0 g ${DIAMOND} f`, 0.5);
    expect(Math.abs(small - separate)).toBeLessThanOrEqual(TOLERANCE);
  });

  test('conserva una línea fina que ocupa toda su caja', () => {
    const page = renderSpec({
      content: 'q 1 0 0 0.25 0 50 cm /F Do Q',
      resources: '<< /XObject << /F 10 0 R >> >>',
      objects: [[10, form('0 g 0 0 100 1 re f', '/BBox [0 0 100 1] /Resources << >>')]],
    });
    const shade = page.colorAt(50, 50)[0] ?? 0;
    expect(Math.abs(shade - 255 * 0.75)).toBeLessThanOrEqual(TOLERANCE);
  });

  test('sigue recortando con exactitud las cajas grandes', () => {
    const page = renderSpec({
      content: '/F Do',
      resources: '<< /XObject << /F 10 0 R >> >>',
      objects: [[10, form('0 g 0 0 100 100 re f', '/BBox [10 10 20.5 20] /Resources << >>')]],
    });
    expect(page.colorAt(19, 15)[0]).toBe(0);
    expect(Math.abs((page.colorAt(20, 15)[0] ?? 0) - HALF_COVERED)).toBeLessThanOrEqual(TOLERANCE);
    expect(page.colorAt(21, 15)[0]).toBe(255);
  });

  test('no deja salir la tinta que pinta fuera de su caja', () => {
    const page = renderSpec({
      content: '/F Do',
      resources: '<< /XObject << /F 10 0 R >> >>',
      objects: [[10, form('0 g 0 50.5 100 .5 re f', '/BBox [0 50 100 50.25] /Resources << >>')]],
    });
    expect(page.problems).toEqual([]);
    expect(page.colorAt(20, 50)[0]).toBe(255);
  });

  const thinPage = (operators: string, box: string, around = '/F Do', extra = '') =>
    renderSpec({
      content: around,
      resources: '<< /XObject << /F 10 0 R >> >>',
      objects: [
        [10, form(operators, `/BBox [${box}] /Resources << ${extra} >>`)],
        [
          11,
          {
            dictionary:
              '/Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceGray /BitsPerComponent 8',
            data: new Uint8Array(16),
          },
        ],
      ],
    });

  test('conserva una imagen que sobresale de su caja', () => {
    const page = thinPage(
      'q 100 0 0 4 0 50 cm /Im Do Q',
      '0 50 100 51',
      '/F Do',
      '/XObject << /Im 11 0 R >>',
    );
    expect(page.problems).toEqual([]);
    expect(page.colorAt(20, 50)[0]).toBe(0);
    expect(page.colorAt(20, 51)[0]).toBe(255);
  });

  test('no acumula la tinta que queda pegada por fuera', () => {
    const touching = Array.from({ length: 40 }, () => '0 50.25 100 .125 re f').join('\n');
    expect(thinPage(`0 g ${touching}`, '0 50 100 50.25').colorAt(20, 50)[0]).toBe(255);
  });

  test('corta las figuras por el borde exacto de la caja', () => {
    const page = thinPage('0 g 0 50.125 100 .5 re f', '0 50 100 50.25');
    expect(Math.abs((page.colorAt(20, 50)[0] ?? 0) - 255 * 0.875)).toBeLessThanOrEqual(1);
  });

  test('pinta una sola vez la cobertura de un trazo que llena la caja', () => {
    const page = thinPage('.25 w 0 50.125 m 100 50.125 l S', '0 50 100 50.25');
    expect(Math.abs((page.colorAt(20, 50)[0] ?? 0) - 255 * 0.75)).toBeLessThanOrEqual(1);
  });

  test('no pinta un sombreado recortado fuera de la caja', () => {
    const page = thinPage(
      '0 50.5 100 .5 re W n /Sh sh',
      '0 50 100 50.25',
      '/F Do',
      '/Shading << /Sh << /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 100 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [0] /C1 [0] /N 1 >> >> >>',
    );
    expect(page.problems).toEqual([]);
    expect(page.colorAt(20, 50)[0]).toBe(255);
  });

  test.each([
    ['sigue un trazado después de cerrarlo', '0 50 100 2 re 100 50 l f*', '0 50 100 51', 20, 0],
    ['no aplica dos veces el borde lateral', '-5 49 110 4 re f', '.5 50 99.5 51', 0, 127.5],
    [
      'no corta dos veces una figura recortada',
      '0 49 100 2 re W n 0 49 100 3 re f',
      '0 50.5 100 51.5',
      20,
      127.5,
    ],
    ['conserva un lazo diminuto', '0 50 m 1 50 1 51 0 50 c f', '0 50 .99 51', 0, 217],
    [
      'no acumula tinta exterior dentro de un recorte igual a la caja',
      `0 50 100 .25 re W n ${'0 50.25 100 .125 re f '.repeat(40)}`,
      '0 50 100 50.25',
      20,
      255,
    ],
  ] as const)('%s', (_, operators, box, column, expected) => {
    const page = thinPage(`0 g ${operators}`, box);
    expect(page.problems).toEqual([]);
    expect(Math.abs((page.colorAt(column, 50)[0] ?? 0) - expected)).toBeLessThanOrEqual(2);
  });
});
