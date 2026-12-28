import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { MAX_OPERAND_DEPTH } from '../src/content/operand-parser.ts';
import {
  createOperatorBudget,
  MAX_OPERANDS,
  MAX_OPERATORS,
  readContentOperators,
} from '../src/content/operator-reader.ts';
import { createProblemRecorder } from '../src/content/problem-report.ts';
import { MAX_REPORTED_PROBLEMS } from '../src/content/problem-report.ts';
import {
  concatenateBytes,
  describePath,
  interpretContent,
  type FillCall,
  type StrokeCall,
} from './content-fixtures.ts';

const encoder = new TextEncoder();

function requireFill(fill: FillCall | undefined): FillCall {
  if (fill === undefined) throw new Error('Falta el relleno');
  return fill;
}

function requireStroke(stroke: StrokeCall | undefined): StrokeCall {
  if (stroke === undefined) throw new Error('Falta el trazo');
  return stroke;
}

test('sin /Contents la página queda en blanco y sin problemas', () => {
  const { recording, report } = interpretContent({});

  expect(recording.calls).toEqual([]);
  expect(report).toEqual({ problems: [], problemCount: 0, completion: { kind: 'complete' } });
});

test('un array de /Contents vacío deja la página en blanco', () => {
  const { recording, report } = interpretContent({ contents: [] });

  expect(recording.calls).toEqual([]);
  expect(report.problemCount).toBe(0);
});

test('interpreta un content stream comprimido con Flate', () => {
  const { recording, report } = interpretContent({
    contents: [
      {
        dictionary: '/Filter /FlateDecode',
        data: deflateSync(encoder.encode('0 0 10 10 re f')),
      },
    ],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills).toHaveLength(1);
});

test('una operación puede repartirse entre dos streams', () => {
  const { recording, report } = interpretContent({
    contents: ['0 0 10 10', 're f'],
  });

  expect(report.problemCount).toBe(0);
  expect(describePath(requireFill(recording.fills[0]).path)).toEqual([
    ['move', 0, 0],
    ['line', 10, 0],
    ['line', 10, 10],
    ['line', 0, 10],
    ['close'],
  ]);
});

test('un número no cruza la frontera entre dos streams', () => {
  const { recording, report } = interpretContent({
    contents: ['0 0 m 1', '0 10 l S'],
  });

  expect(report.problemCount).toBe(0);
  expect(describePath(requireStroke(recording.strokes[0]).path)).toEqual([
    ['move', 0, 0],
    ['line', 0, 10],
  ]);
});

test('un stream roto en medio del array cuesta solo ese stream', () => {
  const { recording, report } = interpretContent({
    contents: [
      '1 0 0 rg 0 0 10 10 re f',
      { dictionary: '/Filter /FiltroDesconocido', data: encoder.encode('0 0 99 99 re f') },
      '0 0 1 rg 20 20 10 10 re f',
    ],
  });

  expect(report.problemCount).toBe(1);
  expect(recording.fills.map((fill) => fill.color)).toEqual([
    { red: 255, green: 0, blue: 0 },
    { red: 0, green: 0, blue: 255 },
  ]);
});

test('un elemento del array que no es un stream anota un problema y sigue', () => {
  const { recording, report } = interpretContent({
    contentsEntry: '[100 0 R 101 0 R]',
    extraObjects: [
      [100, '42'],
      [101, { dictionary: '', data: encoder.encode('0 0 10 10 re f') }],
    ],
  });

  expect(report.problemCount).toBe(1);
  expect(recording.fills).toHaveLength(1);
});

test('un stream truncado en medio de un operando no aborta la página', () => {
  const cases = [
    { contents: '0 0 m (texto sin cerrar', problems: 1 },
    { contents: '0 0 m [1 2', problems: 1 },
    { contents: '0 0 m 10', problems: 0 },
  ];

  for (const { contents, problems } of cases) {
    const { recording, report } = interpretContent({ contents });
    expect(recording.calls).toEqual([]);
    expect(report.problemCount).toBe(problems);
  }
});

test('un operador desconocido y operandos incorrectos no impiden los rellenos vecinos', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 10 10 re f ' + 'nope 1 2 ' + '(texto) rg ' + '1 2 cm ' + '20 20 10 10 re f',
  });

  expect(recording.fills).toHaveLength(2);
  expect(report.problemCount).toBe(3);
  expect(recording.fills[0]?.matrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  expect(recording.fills[1]?.matrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  expect(recording.fills[1]?.color).toEqual({ red: 0, green: 0, blue: 0 });
});

test('los operadores que aún no se dibujan se reconocen e ignoran sin problema', () => {
  const { recording, report } = interpretContent({
    contents: '/Tag BMC /Tag << /A 1 >> BDC EMC /Tag MP /X DP 0 0 d0 0 0 0 0 0 0 d1',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.calls).toEqual([]);
});

test('entre BX y EX los operadores desconocidos no son problema', () => {
  const inside = interpretContent({
    contents: 'BX operadorRaro 1 2 EX 0 0 10 10 re f',
  });
  const outside = interpretContent({
    contents: 'operadorRaro 0 0 10 10 re f',
  });

  expect(inside.report.problemCount).toBe(0);
  expect(inside.recording.fills).toHaveLength(1);
  expect(outside.report.problemCount).toBe(1);
  expect(outside.recording.fills).toHaveLength(1);
});

test('salta una imagen en línea con EI y operadores falsos dentro de los datos', () => {
  const data = concatenateBytes(
    encoder.encode('abcEIx /EI 1 0 0 rg 0 0 77 77 re f EIx'),
    Uint8Array.of(0, 255, 40, 41, 92),
    encoder.encode(' q 0 0 m EIq'),
  );
  const contents = concatenateBytes(
    encoder.encode('1 0 0 rg 0 0 10 10 re f\nBI /W 1 /H 1 /CS /G /BPC 8 /F /AHx ID '),
    data,
    encoder.encode('\nEI\n0 0 1 rg 0 0 20 20 re f'),
  );
  const { recording, report } = interpretContent({ contents });

  expect(report.problemCount).toBe(1);
  expect(recording.fills).toHaveLength(2);
  expect(recording.fills[0]?.color).toEqual({ red: 255, green: 0, blue: 0 });
  expect(recording.fills[1]?.color).toEqual({ red: 0, green: 0, blue: 255 });
  expect(describePath(requireFill(recording.fills[1]).path)).toEqual([
    ['move', 0, 0],
    ['line', 20, 0],
    ['line', 20, 20],
    ['line', 0, 20],
    ['close'],
  ]);
});

test('una imagen en línea sin EI consume hasta el final sin colgarse', () => {
  const { report } = interpretContent({ contents: 'BI /W 1 ID abc' });

  expect(report.problemCount).toBe(1);
});

test('una imagen en línea puede terminar con EI al final del stream', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 10 10 re f BI /W 1 ID abc EI',
  });

  expect(report.problemCount).toBe(1);
  expect(recording.fills).toHaveLength(1);
});

test('descarta tokens ilegibles entre dos rellenos sin abortar ni desordenar operandos', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 10 10 re f 1.2.3 ) > 0 0 20 20 re f',
  });

  expect(recording.fills).toHaveLength(2);
  expect(report.problemCount).toBe(3);
});

test('ignora los comentarios del content stream', () => {
  const { recording, report } = interpretContent({
    contents: '0 0 10 10 re f % comentario\n20 20 10 10 re f',
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills).toHaveLength(2);
});

test('tolera basura binaria que termina sin colgarse', () => {
  const garbage = new Uint8Array(4096);
  for (let index = 0; index < garbage.length; index += 1) garbage[index] = index % 256;
  const { report } = interpretContent({ contents: garbage });

  expect(report.problemCount).toBeGreaterThan(0);
});

test.each([
  {
    name: 'arrays anidados',
    contents: `${'['.repeat(MAX_OPERAND_DEPTH + 10)}${']'.repeat(MAX_OPERAND_DEPTH + 10)} 0 0 10 10 re f`,
  },
  {
    name: 'diccionarios anidados',
    contents: `${'<< /A '.repeat(MAX_OPERAND_DEPTH + 10)}1${' >>'.repeat(MAX_OPERAND_DEPTH + 10)} 0 0 10 10 re f`,
  },
])('limita la profundidad de $name y sigue interpretando', ({ contents }) => {
  const { recording, report } = interpretContent({ contents });

  expect(report.problemCount).toBeGreaterThan(0);
  expect(recording.fills).toHaveLength(1);
  expect(describePath(requireFill(recording.fills[0]).path)).toEqual([
    ['move', 0, 0],
    ['line', 10, 0],
    ['line', 10, 10],
    ['line', 0, 10],
    ['close'],
  ]);
});

test('limita los operandos acumulados y conserva los últimos', () => {
  const contents = `${'1 '.repeat(MAX_OPERANDS + 10)}0 0 10 10 re f`;
  const { recording, report } = interpretContent({ contents });

  expect(report.problemCount).toBe(1);
  expect(recording.fills).toHaveLength(1);
  expect(describePath(requireFill(recording.fills[0]).path)).toEqual([
    ['move', 0, 0],
    ['line', 10, 0],
    ['line', 10, 10],
    ['line', 0, 10],
    ['close'],
  ]);
});

test('limita el número de operadores interpretados', () => {
  const recorder = createProblemRecorder();
  let consumed = 0;
  readContentOperators(
    new TextEncoder().encode('n '.repeat(11)),
    recorder,
    () => {
      consumed += 1;
    },
    createOperatorBudget(10),
  );

  expect(createOperatorBudget().limit).toBe(MAX_OPERATORS);
  expect(consumed).toBe(10);
  expect(recorder.problemCount).toBe(1);
});

test('limita la cantidad de problemas guardados pero cuenta todos', () => {
  const contents = 'zz '.repeat(MAX_REPORTED_PROBLEMS + 5);
  const { report } = interpretContent({ contents });

  expect(report.problems).toHaveLength(MAX_REPORTED_PROBLEMS);
  expect(report.problemCount).toBe(MAX_REPORTED_PROBLEMS + 5);
});

test('lee un array con miles de content streams', () => {
  const contents = new Array(20_000).fill('');
  contents.push('0 0 10 10 re f');
  const { recording, report } = interpretContent({ contents });

  expect(report.problemCount).toBe(0);
  expect(recording.fills).toHaveLength(1);
});

test('usa la matriz inicial como CTM', () => {
  const initial = { a: 0, b: 1, c: -1, d: 0, e: 100, f: 200 };
  const { recording, report } = interpretContent({ contents: '0 0 m 10 0 l S' }, initial);

  expect(report.problemCount).toBe(0);
  expect(recording.strokes[0]?.matrix).toEqual(initial);
});

test('concatena varios streams con separadores sin perder operadores', () => {
  const { recording, report } = interpretContent({
    contents: ['0 0 m', '10 0 l', '', 'S'],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.strokes).toHaveLength(1);
});
