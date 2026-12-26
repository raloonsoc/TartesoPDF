import { expect, test } from 'bun:test';
import { MAX_GRAPHICS_STATE_DEPTH } from '../src/content/graphics-state.ts';
import { describePath, interpretContent } from './content-fixtures.ts';

test.each([
  {
    name: 'escala y después traslación',
    contents: '2 0 0 2 0 0 cm 1 0 0 1 10 0 cm 0 0 m 10 0 l S',
    matrix: { a: 2, b: 0, c: 0, d: 2, e: 20, f: 0 },
    deviceX: 40,
  },
  {
    name: 'traslación y después escala',
    contents: '1 0 0 1 10 0 cm 2 0 0 2 0 0 cm 0 0 m 10 0 l S',
    matrix: { a: 2, b: 0, c: 0, d: 2, e: 10, f: 0 },
    deviceX: 30,
  },
])('compone dos cm en orden correcto: $name', ({ contents, matrix, deviceX }) => {
  const { recording, report } = interpretContent({ contents });

  expect(report.problemCount).toBe(0);
  const [stroke] = recording.strokes;
  if (stroke === undefined) throw new Error('Falta el trazo');
  expect(stroke.matrix).toEqual(matrix);
  expect(stroke.matrix.a * 10 + stroke.matrix.c * 0 + stroke.matrix.e).toBe(deviceX);
});

test('usa los últimos seis operandos de cm si sobran', () => {
  const { recording, report } = interpretContent({
    contents: '9 1 2 0 0 2 0 0 cm 0 0 m 10 0 l S',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.strokes[0]?.matrix).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 });
});

test('q y Q restauran la matriz, el color y el estilo de trazo', () => {
  const { recording, report } = interpretContent({
    contents:
      '2 w 0 0 0 rg 2 0 0 2 0 0 cm ' +
      'q 5 w 1 0 0 rg 1 0 0 1 10 20 cm 0 0 10 10 re f Q ' +
      '0 0 10 10 re S',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.calls).toEqual(['fill', 'stroke']);
  const [fill] = recording.fills;
  expect(fill?.matrix).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 20, f: 40 });
  expect(fill?.color).toEqual({ red: 255, green: 0, blue: 0 });
  const [stroke] = recording.strokes;
  expect(stroke?.matrix).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 });
  expect(stroke?.color).toEqual({ red: 0, green: 0, blue: 0 });
  expect(stroke?.style).toEqual({
    width: 2,
    cap: 'butt',
    join: 'miter',
    miterLimit: 10,
    dash: { lengths: [], phase: 0 },
  });
});

test('el path en construcción no forma parte del estado gráfico', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 m q 10 0 l Q 10 10 l f',
  });

  expect(report.problemCount).toBe(0);
  const [fill] = recording.fills;
  if (fill === undefined) throw new Error('Falta el relleno');
  expect(describePath(fill.path)).toEqual([
    ['move', 0, 0],
    ['line', 10, 0],
    ['line', 10, 10],
  ]);
});

test('Q conserva los puntos construidos bajo un cm dentro de q', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 m q 2 0 0 2 0 0 cm 10 0 l Q 10 10 l f',
  });

  expect(report.problemCount).toBe(0);
  const [fill] = recording.fills;
  if (fill === undefined) throw new Error('Falta el relleno');
  expect(fill.matrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  expect(describePath(fill.path)).toEqual([
    ['move', 0, 0],
    ['line', 20, 0],
    ['line', 10, 10],
  ]);
});

test('empareja los Q con los q que superan el tope de profundidad', () => {
  const contents = `${'q '.repeat(MAX_GRAPHICS_STATE_DEPTH)}q 9 w Q 0 0 m 10 0 l S Q 0 0 m 10 0 l S`;
  const { recording, report } = interpretContent({ contents });

  expect(report.problemCount).toBe(0);
  expect(recording.strokes).toHaveLength(2);
  expect(recording.strokes[0]?.style.width).toBe(9);
  expect(recording.strokes[1]?.style.width).toBe(1);
});

test('ignora un Q de más y anota un problema', () => {
  const { recording, report } = interpretContent({
    contents: 'Q 0 0 m 1 1 l S',
  });

  expect(report.problemCount).toBe(1);
  expect(recording.strokes).toHaveLength(1);
});

test('aplica estilos de trazo por omisión', () => {
  const { recording } = interpretContent({ contents: '0 0 m 1 1 l S' });

  expect(recording.strokes[0]?.style).toEqual({
    width: 1,
    cap: 'butt',
    join: 'miter',
    miterLimit: 10,
    dash: { lengths: [], phase: 0 },
  });
});

test('aplica w, J, j, M y d y reconoce i y ri', () => {
  const { recording, report } = interpretContent({
    contents: '3 w 1 J 2 j 4 M [5 2] 3 d 0.5 i /RelativeColorimetric ri ' + '0 0 m 10 0 l S',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.strokes[0]?.style).toEqual({
    width: 3,
    cap: 'round',
    join: 'bevel',
    miterLimit: 4,
    dash: { lengths: [5, 2], phase: 3 },
  });
});

test('d usa los dos últimos operandos si sobran', () => {
  const { recording, report } = interpretContent({
    contents: '7 [2 3] 4 d 0 0 m 1 0 l S',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.strokes[0]?.style.dash).toEqual({ lengths: [2, 3], phase: 4 });
});

test('aplica gs con LW, LC, LJ, ML y D e ignora las demás propiedades', () => {
  const { recording, report } = interpretContent({
    contents: '/GS1 gs 0 0 m 10 0 l S',
    resources: '<< /ExtGState 10 0 R >>',
    extraObjects: [
      [10, '<< /GS1 11 0 R >>'],
      [
        11,
        '<< /LW 4 /LC 1 /LJ 2 /ML 7 /D [[3 1] 2] /CA 0.5 /ca 0.5 /BM /Multiply /SMask << /S /None >> /Font [[/F1 5 0 R]] >>',
      ],
    ],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.strokes[0]?.style).toEqual({
    width: 4,
    cap: 'round',
    join: 'bevel',
    miterLimit: 7,
    dash: { lengths: [3, 1], phase: 2 },
  });
});

test('anota un problema si gs apunta a un estado gráfico inexistente', () => {
  const { recording, report } = interpretContent({
    contents: '/NoExiste gs 0 0 m 1 0 l S',
    resources: '<< /ExtGState << /GS1 << /LW 4 >> >> >>',
  });

  expect(report.problemCount).toBe(1);
  expect(recording.strokes[0]?.style.width).toBe(1);
});
