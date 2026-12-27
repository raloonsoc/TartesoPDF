import { describe, expect, test } from 'bun:test';
import {
  type CaseResult,
  describeCause,
  formatSuiteReport,
  parseSuiteOutput,
  tallyByGroup,
} from './arena/conformance-report.ts';
import { ArenaReportError } from './arena/report.ts';

function headerLine(cases: readonly string[]): string {
  return JSON.stringify({ tipo: 'corpus', semilla: 7, lado: 992, limite: 30, casos: cases });
}

const HEADER = headerLine(['base']);

function caseLine(fields: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({
    tipo: 'caso',
    nombre: 'base',
    grupo: 'color',
    clase: 'bien',
    dif: 0,
    medio: [1, 2, 3],
    objetivo: [1, 2, 3],
    casillas: null,
    senal: null,
    stderr: null,
    ...fields,
  });
}

function result(fields: Partial<CaseResult>): CaseResult {
  return {
    name: 'base',
    group: 'color',
    verdict: 'bien',
    difference: undefined,
    average: undefined,
    target: undefined,
    cells: undefined,
    signal: undefined,
    stderr: undefined,
    ...fields,
  };
}

describe('lectura de la salida del arnés', () => {
  test('lee el corpus y cada caso, con los nulos como ausentes', () => {
    const suite = parseSuiteOutput(
      `${HEADER}\n${caseLine({ senal: 'SIGSEGV', clase: 'cierre' })}\n`,
    );
    expect(suite.seed).toBe(7);
    expect(suite.side).toBe(992);
    expect(suite.limitSeconds).toBe(30);
    expect(suite.cases).toEqual([
      result({
        verdict: 'cierre',
        difference: 0,
        average: [1, 2, 3],
        target: [1, 2, 3],
        signal: 'SIGSEGV',
      }),
    ]);
  });

  test('rechaza una salida sin la línea del corpus', () => {
    expect(() => parseSuiteOutput(`${caseLine({})}\n`)).toThrow(ArenaReportError);
  });

  test('rechaza una salida sin casos', () => {
    expect(() => parseSuiteOutput(`${HEADER}\n`)).toThrow(ArenaReportError);
  });

  test('rechaza una salida truncada entre dos casos', () => {
    const output = `${headerLine(['base', 'otro'])}\n${caseLine({})}\n`;
    expect(() => parseSuiteOutput(output)).toThrow('faltan 1 de 2 casos: otro');
  });

  test('rechaza casos repetidos o que la cabecera no anuncia', () => {
    const repeated = `${headerLine(['base', 'otro'])}\n${caseLine({})}\n${caseLine({})}\n`;
    expect(() => parseSuiteOutput(repeated)).toThrow('caso repetido: base');
    const unknown = `${HEADER}\n${caseLine({})}\n${caseLine({ nombre: 'intruso' })}\n`;
    expect(() => parseSuiteOutput(unknown)).toThrow('caso no anunciado: intruso');
  });

  test('rechaza una clase desconocida y una línea truncada', () => {
    expect(() => parseSuiteOutput(`${HEADER}\n${caseLine({ clase: 'regular' })}`)).toThrow(
      ArenaReportError,
    );
    expect(() => parseSuiteOutput(`${HEADER}\n{"tipo":"caso"`)).toThrow(ArenaReportError);
  });
});

describe('agrupación', () => {
  test('cuenta los casos correctos de cada grupo, del peor al mejor', () => {
    const cases = [
      result({ group: 'color' }),
      result({ group: 'filtro', verdict: 'mal' }),
      result({ group: 'filtro' }),
      result({ group: 'hostil', verdict: 'aguanta' }),
    ];
    expect(tallyByGroup(cases)).toEqual([
      { name: 'filtro', correct: 1, total: 2 },
      { name: 'color', correct: 1, total: 1 },
      { name: 'hostil', correct: 1, total: 1 },
    ]);
  });
});

describe('causa de un fallo', () => {
  test('un color erróneo dice lo obtenido y lo esperado', () => {
    const failed = result({
      verdict: 'mal',
      difference: 54,
      average: [117, 124, 117],
      target: [32, 146, 172],
    });
    expect(describeCause(failed, 30)).toBe(
      'color (117, 124, 117) en vez de (32, 146, 172), diferencia 54',
    );
  });

  test('una rejilla dice cuántas casillas están bien', () => {
    expect(describeCause(result({ verdict: 'mal', cells: [3, 8] }), 30)).toBe(
      'solo 3 de 8 casillas bien',
    );
  });

  test('sin salida, cierre, cuelgue y memoria tienen su causa', () => {
    expect(describeCause(result({ verdict: 'sin_salida' }), 30)).toBe('no escribe un PPM legible');
    expect(describeCause(result({ verdict: 'cierre', signal: 'SIGABRT' }), 30)).toBe(
      'muere por SIGABRT',
    );
    expect(describeCause(result({ verdict: 'cuelgue' }), 45)).toBe('no termina en 45 s');
    expect(describeCause(result({ verdict: 'memoria' }), 30)).toBe('supera el tope de memoria');
  });

  test('añade la última línea de stderr', () => {
    expect(describeCause(result({ verdict: 'sin_salida', stderr: 'sin memoria' }), 30)).toBe(
      'no escribe un PPM legible; stderr: sin memoria',
    );
  });
});

describe('informe', () => {
  const cases = [
    result({ name: 'uno', group: 'filtro' }),
    result({ name: 'dos', group: 'filtro', verdict: 'sin_salida' }),
  ];

  test('escribe la nota, los grupos y los casos que fallan', () => {
    const report = formatSuiteReport('Conformidad', {
      seed: 7,
      side: 992,
      limitSeconds: 30,
      cases,
    });
    expect(report).toContain('Conformidad: 1 de 2 (50.0 %)');
    expect(report).toContain('Semilla: 7');
    expect(report).toMatch(/filtro\s+1 de 2\s+50\.0 %/);
    expect(report).toMatch(/dos\s+filtro\s+sin_salida\s+no escribe un PPM legible/);
    expect(report).not.toMatch(/^uno/m);
  });

  test('sin fallos lo dice', () => {
    const report = formatSuiteReport('Estabilidad', {
      seed: undefined,
      side: 1000,
      limitSeconds: 45,
      cases: [result({ verdict: 'aguanta' })],
    });
    expect(report).toContain('Estabilidad: 1 de 1 (100.0 %)');
    expect(report).toContain('Semilla: sin semilla');
    expect(report).toContain('Ningún caso falla.');
  });
});
