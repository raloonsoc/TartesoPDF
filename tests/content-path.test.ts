import { expect, test } from 'bun:test';
import { describePath, interpretContent } from './content-fixtures.ts';
import { PathVerb } from '../src/content/path.ts';
import {
  MAX_PATH_SEGMENTS,
  createPathState,
  cubicTo,
  MAX_PATH_COORDINATES,
  moveTo,
} from '../src/content/path-builder.ts';
import { createProblemRecorder } from '../src/content/problem-report.ts';

test('construye un path con m, l, c, v, y y h', () => {
  const { recording, report } = interpretContent({
    contents: '1 2 m 3 4 l 5 6 7 8 9 10 c 11 12 13 14 v 15 16 17 18 y h f',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.calls).toEqual(['fill']);
  const [fill] = recording.fills;
  expect(fill?.rule).toBe('nonzero');
  expect(fill?.color).toEqual({ red: 0, green: 0, blue: 0 });
  expect(fill?.matrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  if (fill === undefined) throw new Error('Falta el relleno');
  expect(describePath(fill.path)).toEqual([
    ['move', 1, 2],
    ['line', 3, 4],
    ['cubic', 5, 6, 7, 8, 9, 10],
    ['cubic', 9, 10, 11, 12, 13, 14],
    ['cubic', 15, 16, 17, 18, 17, 18],
    ['close'],
  ]);
});

test('lee números de PDF con signo, punto inicial y punto final', () => {
  const { recording, report } = interpretContent({
    contents: '1 2 m .5 -.5 l +1 4. l S',
  });

  expect(report.problemCount).toBe(0);
  const [stroke] = recording.strokes;
  if (stroke === undefined) throw new Error('Falta el trazo');
  expect(describePath(stroke.path)).toEqual([
    ['move', 1, 2],
    ['line', 0.5, -0.5],
    ['line', 1, 4],
  ]);
});

test('un m seguido de otro m sustituye al primero', () => {
  const { recording, report } = interpretContent({
    contents: '1 1 m 2 2 m 3 3 m 4 4 l S',
  });

  expect(report.problemCount).toBe(0);
  const [stroke] = recording.strokes;
  if (stroke === undefined) throw new Error('Falta el trazo');
  expect(describePath(stroke.path)).toEqual([
    ['move', 3, 3],
    ['line', 4, 4],
  ]);
});

test('re construye un rectángulo', () => {
  const { recording } = interpretContent({ contents: '10 20 5 6 re f' });
  const [fill] = recording.fills;
  if (fill === undefined) throw new Error('Falta el relleno');
  expect(describePath(fill.path)).toEqual([
    ['move', 10, 20],
    ['line', 15, 20],
    ['line', 15, 26],
    ['line', 10, 26],
    ['close'],
  ]);
});

test('re admite lados negativos y deja el punto actual en su origen', () => {
  const { recording, report } = interpretContent({
    contents: '10 20 -5 -6 re 30 40 50 60 v S',
  });

  expect(report.problemCount).toBe(0);
  const [stroke] = recording.strokes;
  if (stroke === undefined) throw new Error('Falta el trazo');
  expect(describePath(stroke.path)).toEqual([
    ['move', 10, 20],
    ['line', 5, 20],
    ['line', 5, 14],
    ['line', 10, 14],
    ['close'],
    ['cubic', 10, 20, 30, 40, 50, 60],
  ]);
});

test('ignora l, c, v e y cuando no hay punto actual', () => {
  const { recording, report } = interpretContent({
    contents: '10 10 l 20 20 30 30 40 40 c 50 50 60 60 v 70 70 80 80 y 0 0 m 1 1 l f',
  });

  expect(report.problemCount).toBe(4);
  expect(recording.fills).toHaveLength(1);
  const [fill] = recording.fills;
  if (fill === undefined) throw new Error('Falta el relleno');
  expect(describePath(fill.path)).toEqual([
    ['move', 0, 0],
    ['line', 1, 1],
  ]);
});

test.each([
  { operator: 'f', calls: ['fill'], rule: 'nonzero', closed: false },
  { operator: 'F', calls: ['fill'], rule: 'nonzero', closed: false },
  { operator: 'f*', calls: ['fill'], rule: 'even-odd', closed: false },
  { operator: 'S', calls: ['stroke'], rule: undefined, closed: false },
  { operator: 's', calls: ['stroke'], rule: undefined, closed: true },
  { operator: 'B', calls: ['fill', 'stroke'], rule: 'nonzero', closed: false },
  { operator: 'B*', calls: ['fill', 'stroke'], rule: 'even-odd', closed: false },
  { operator: 'b', calls: ['fill', 'stroke'], rule: 'nonzero', closed: true },
  { operator: 'b*', calls: ['fill', 'stroke'], rule: 'even-odd', closed: true },
  { operator: 'n', calls: [], rule: undefined, closed: false },
])('el operador $operator pinta con las llamadas $calls', ({ operator, calls, rule, closed }) => {
  const { recording, report } = interpretContent({
    contents: `0 0 m 10 0 l 10 10 l ${operator}`,
  });

  const expectedCalls = [...calls];
  expect(report.problemCount).toBe(0);
  expect(recording.calls).toEqual(expectedCalls);
  if (rule !== undefined) expect(recording.fills[0]?.rule).toBe(rule);
  if (operator === 'B' || operator === 'B*' || operator === 'b' || operator === 'b*') {
    expect(recording.fills[0]?.path).toEqual(recording.strokes[0]?.path);
  }
  if (expectedCalls.includes('stroke')) {
    const verbs = [...(recording.strokes[0]?.path.verbs ?? [])];
    expect(verbs.at(-1) === PathVerb.close).toBe(closed);
  }
});

test('re b no añade un segundo cierre al rectángulo', () => {
  const { recording } = interpretContent({ contents: '0 0 10 10 re b' });

  expect(recording.calls).toEqual(['fill', 'stroke']);
  const [stroke] = recording.strokes;
  if (stroke === undefined) throw new Error('Falta el trazo');
  expect(describePath(stroke.path)).toEqual([
    ['move', 0, 0],
    ['line', 10, 0],
    ['line', 10, 10],
    ['line', 0, 10],
    ['close'],
  ]);
});

test('W y W* acumulan el recorte pendiente hasta pintar o terminar el path', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 10 10 re W W* f',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills).toHaveLength(1);
  expect(recording.calls).toEqual(['fill']);
  expect(recording.clips).toHaveLength(1);
  expect(recording.clips[0]?.rule).toBe('even-odd');
});

test('cm en medio de un path conserva los puntos ya construidos donde estaban', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 m 10 0 l 2 0 0 2 0 0 cm 10 0 l S',
  });

  expect(report.problemCount).toBe(0);
  const [stroke] = recording.strokes;
  if (stroke === undefined) throw new Error('Falta el trazo');
  expect(stroke.matrix).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 });
  expect(describePath(stroke.path)).toEqual([
    ['move', 0, 0],
    ['line', 5, 0],
    ['line', 10, 0],
  ]);
  expect(stroke.matrix.a * 5 + stroke.matrix.e).toBe(10);
  expect(stroke.matrix.a * 10 + stroke.matrix.e).toBe(20);
});

test('cm en medio de un path transforma también los controles de una curva', () => {
  const { recording } = interpretContent({
    contents: '1 3 m 5 7 9 11 13 15 c 2 0 0 2 0 0 cm 1 1 l S',
  });

  const [stroke] = recording.strokes;
  if (stroke === undefined) throw new Error('Falta el trazo');
  expect(describePath(stroke.path)).toEqual([
    ['move', 0.5, 1.5],
    ['cubic', 2.5, 3.5, 4.5, 5.5, 6.5, 7.5],
    ['line', 1, 1],
  ]);
});

test('un cm singular aplasta lo que se pinta hasta el Q', () => {
  const { recording, report } = interpretContent({
    contents: 'q 0 0 0 0 5 6 cm 0 0 10 10 re f Q 0 0 10 10 re f',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills.map((fill) => fill.matrix)).toEqual([
    { a: 0, b: 0, c: 0, d: 0, e: 5, f: 6 },
    { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  ]);
});

test('un cm singular en medio de un path anota un problema', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 m 10 0 l 0 0 0 0 0 0 cm 10 0 l S',
  });

  expect(report.problemCount).toBe(1);
  const [stroke] = recording.strokes;
  if (stroke === undefined) throw new Error('Falta el trazo');
  expect(stroke.matrix).toEqual({ a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 });
  expect(describePath(stroke.path)).toEqual([
    ['move', 0, 0],
    ['line', 10, 0],
    ['line', 10, 0],
  ]);
});

test('el path se vacía después de pintarlo', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 m 10 0 l S 20 20 l S',
  });

  expect(report.problemCount).toBe(1);
  expect(recording.strokes).toHaveLength(1);
});

test('limita el número de segmentos de un path', () => {
  const contents = `0 0 m ${'1 0 l '.repeat(MAX_PATH_SEGMENTS + 5)}S`;
  const { recording, report } = interpretContent({ contents });

  expect(recording.strokes).toHaveLength(1);
  expect(report.problemCount).toBe(1);
  expect(recording.strokes[0]?.path.verbs.length).toBeLessThanOrEqual(MAX_PATH_SEGMENTS);
}, 30_000);

test('las coordenadas de un trazado nunca reservan más que su tope', () => {
  const state = createPathState(createProblemRecorder());
  moveTo(state, 0, 0);
  for (let index = 0; index < MAX_PATH_SEGMENTS; index++) cubicTo(state, 1, 2, 3, 4, 5, 6);

  expect(state.builder.points.length).toBeLessThanOrEqual(MAX_PATH_COORDINATES);
  expect(state.builder.pointCount).toBeLessThanOrEqual(MAX_PATH_COORDINATES);
  expect(state.recorder.problems).toHaveLength(1);
});
