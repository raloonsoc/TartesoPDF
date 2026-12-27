import { describe, expect, test } from 'bun:test';
import { parseColdArguments } from './cold/arguments.ts';
import { formatColdReport } from './cold/format.ts';
import type { ProfileTotals } from './cold/profile.ts';
import { spread } from './cold/statistics.ts';

const TOTALS: ProfileTotals = {
  page: new Map([
    ['content', 25],
    ['postscript', 25],
    ['raster', 40],
    ['render', 10],
  ]),
  open: new Map(),
  outside: new Map(),
};

function report(totals: ProfileTotals = TOTALS, load = 0.5): string {
  return formatColdReport({
    machine: 'Equipo de prueba',
    bunVersion: '1.4.5',
    longSide: 1000,
    loadStart: load,
    loadEnd: load,
    processorCount: 10,
    profileRuns: 1,
    startup: [0.01, 0.01, 0.01],
    firstLaunchSeconds: 0.5,
    documents: [
      {
        label: 'texto',
        fromCorpus: true,
        runs: [{ wall: 0.2, open: 0.02, page: 0.1 }],
        failures: 0,
        totals,
      },
    ],
  });
}

describe('estadística en frío', () => {
  test('da mediana, peor y recorrido intercuartílico', () => {
    expect(spread([5, 1, 4, 2, 3])).toEqual({ median: 3, worst: 5, interquartile: 2 });
    expect(spread([7])).toEqual({ median: 7, worst: 7, interquartile: 0 });
    expect(spread([])).toBeUndefined();
  });
});

describe('informe en frío', () => {
  test('reparte el tiempo de página según el perfil y deriva el resto', () => {
    const text = report();

    expect(text).toMatch(/texto\s+10\.0\s+20\.0\s+50\.0\s+0\.0\s+50\.0\s+0\.0\s+70\.0/);
    expect(text).toContain('estimad');
    expect(text).toContain('medid');
  });

  test('ordena las issues por el techo de cada una', () => {
    const text = report();
    const order = text.slice(text.indexOf('Techo'));

    expect(order).toMatch(/#32[^\n]+25\.0 %[\s\S]+#31[^\n]+20\.0 %[\s\S]+#33[^\n]+12\.5 %/);
  });

  test('sin muestras de página no inventa el reparto', () => {
    const text = report({ page: new Map(), open: new Map(), outside: new Map() });

    expect(text).toMatch(/texto\s+10\.0\s+20\.0\s+—\s+—\s+—\s+—\s+70\.0/);
  });

  test('avisa cuando el equipo está cargado', () => {
    expect(report(TOTALS, 0.5)).not.toContain('Aviso: equipo cargado');
    expect(report(TOTALS, 6)).toContain('Aviso: equipo cargado');
  });
});

describe('argumentos de just frio', () => {
  test('admite opciones y PDF adicionales', () => {
    expect(
      parseColdArguments(['--pasadas', '3', 'a.pdf', '--perfiles', '2', '--lado', '500']),
    ).toEqual({ runs: 3, profileRuns: 2, longSide: 500, extraFiles: ['a.pdf'] });
  });

  test('rechaza opciones desconocidas y números que no son enteros positivos', () => {
    expect(() => parseColdArguments(['--nada'])).toThrow('uso:');
    expect(() => parseColdArguments(['--pasadas', '0'])).toThrow('--pasadas');
    expect(() => parseColdArguments(['--lado'])).toThrow('--lado');
  });
});
