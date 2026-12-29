import { expect, test } from 'bun:test';
import { RED, renderSpec, stream, WHITE } from './page-fixtures.ts';

type Tiling = {
  readonly bbox: string;
  readonly step?: string;
  readonly matrix?: string;
  readonly content: string;
};

function renderTiling({
  bbox,
  step = '/XStep 10 /YStep 10',
  matrix = '',
  content,
}: Tiling): ReturnType<typeof renderSpec> {
  return renderSpec({
    content: '/Pattern cs /P scn 0 0 100 100 re f 0 1 0 rg 90 90 10 10 re f',
    resources: '<< /Pattern << /P 10 0 R >> >>',
    objects: [
      [
        10,
        stream(
          `1 0 0 rg ${content}`,
          `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [${bbox}] ${step} ${matrix} /Resources << >>`,
        ),
      ],
    ],
  });
}

function expectSquares(page: ReturnType<typeof renderSpec>, shiftX: number): void {
  expect(page.problems).toEqual([]);
  for (const origin of [0, 40, 70]) {
    expect(page.colorAt(origin + shiftX + 4, origin + 4)).toEqual([...RED]);
    expect(page.colorAt(origin + shiftX + 9, origin + 4)).toEqual([...WHITE]);
    expect(page.colorAt(origin + shiftX + 4, origin + 9)).toEqual([...WHITE]);
  }
}

test('las celdas cuya /BBox pasa del paso pintan también lo que cae en las vecinas', () => {
  expectSquares(renderTiling({ bbox: '0 0 30 30', content: '22 22 5 5 re f' }), 0);
});

test('las celdas solapadas se repiten aunque la /BBox no empiece en el origen', () => {
  expectSquares(renderTiling({ bbox: '-20 -20 10 10', content: '2 2 5 5 re f' }), 0);
});

test('las celdas solapadas se repiten con pasos negativos', () => {
  const step = '/XStep -10 /YStep -10';
  expectSquares(renderTiling({ bbox: '0 0 30 30', step, content: '22 22 5 5 re f' }), 0);
});

test('las celdas solapadas se repiten con la matriz girada', () => {
  const matrix = '/Matrix [0 1 -1 0 100 0]';
  const page = renderTiling({ bbox: '0 0 30 30', matrix, content: '22 22 5 5 re f' });
  expectSquares(page, 1);
  expect(page.colorAt(2, 4)).toEqual([...WHITE]);
  expect(page.colorAt(7, 4)).toEqual([...RED]);
});

test('un mosaico que solapa demasiadas celdas se descarta con aviso y la página sigue', () => {
  const page = renderTiling({
    bbox: '0 0 1000 1000',
    step: '/XStep 1 /YStep 1',
    content: '0 0 1 1 re f',
  });
  expect(page.problems.join('\n')).toContain('solapa demasiadas celdas');
  expect(page.colorAt(50, 50)).toEqual([...WHITE]);
  expect(page.colorAt(95, 95)).toEqual([0, 255, 0]);
});

test('un mosaico ampliado 10¹⁸ veces conserva en su sitio el origen de la celda', () => {
  const scale = '1000000000000000000';
  const page = renderTiling({
    bbox: '-12 -70 88 30',
    step: '/XStep 100 /YStep 100',
    matrix: `/Matrix [${scale} 0 0 ${scale} 50 50]`,
    content: '0 0 20 20 re f',
  });
  expect(page.problems).toEqual([]);
  expect(page.colorAt(53, 53)).toEqual([...RED]);
  expect(page.colorAt(80, 80)).toEqual([...RED]);
  expect(page.colorAt(47, 53)).toEqual([...WHITE]);
  expect(page.colorAt(53, 47)).toEqual([...WHITE]);
});

test('un patrón con miles de millones de celdas a la vista se descarta enseguida', () => {
  const page = renderTiling({
    bbox: '0 0 1 1',
    step: '/XStep 1 /YStep 1',
    matrix: '/Matrix [0.0000001 0 0 1000000 0 0]',
    content: '0 0 m 1 0 l 0 1 l f',
  });
  expect(page.problems.join()).toContain('El paso de un patrón es demasiado pequeño');
  expect(page.completion).toEqual({ kind: 'complete' });
  expect(page.colorAt(95, 95)).toEqual([0, 255, 0]);
});
