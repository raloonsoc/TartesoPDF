import { describe, expect, test } from 'bun:test';
import { parseColdArguments } from './cold/arguments.ts';
import {
  type DocumentMeasurement,
  documentsWithoutMeasurement,
  formatColdReport,
} from './cold/format.ts';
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
  rasterFunctions: [
    { file: 'src/raster/kernel-sweep.ts', name: 'processBand', micros: 20 },
    { file: 'src/raster/composite.ts', name: 'compositePixel', micros: 10 },
    { file: 'src/raster/kernel-sort.ts', name: 'siftEdges', micros: 10 },
  ],
};

const EMPTY_TOTALS: ProfileTotals = {
  page: new Map(),
  open: new Map(),
  outside: new Map(),
  rasterFunctions: [],
};

const TEXT: DocumentMeasurement = {
  label: 'texto',
  set: 'normal',
  runs: [{ wall: 0.2, open: 0.02, page: 0.1 }],
  failures: 0,
  partials: 0,
  profiles: { valid: 1, total: 1 },
  totals: TOTALS,
};

function report(documents: readonly DocumentMeasurement[] = [TEXT], load = 0.5): string {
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
    documents,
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

    expect(text).toMatch(/texto\s+200\.0\s+10\.0\s+20\.0\s+50\.0\s+0\.0\s+50\.0\s+0\.0\s+70\.0/);
    expect(text).toContain('estimad');
    expect(text).toContain('medid');
  });

  test('descompone una sola ejecución, la de pared mediana, sin mezclar medianas', () => {
    const runs = [
      { wall: 0.2, open: 0.02, page: 0.1 },
      { wall: 0.3, open: 0.01, page: 0.25 },
      { wall: 0.25, open: 0.1, page: 0.05 },
    ];

    const text = report([{ ...TEXT, runs }]);

    expect(text).toMatch(/texto\s+250\.0\s+10\.0\s+100\.0\s+25\.0\s+0\.0\s+25\.0\s+0\.0\s+90\.0/);
    expect(text).toContain('pared mediana');
  });

  test('el techo de #31 cuenta solo cobertura y composición', () => {
    const text = report();
    const ceilings = text.slice(text.indexOf('Techo de cada'));

    expect(ceilings).toMatch(/#32[^\n]+25\.0 %[\s\S]+#31[^\n]+15\.0 %[\s\S]+#33[^\n]+12\.5 %/);
    expect(ceilings).toContain('#32 contiene a #31');
  });

  test('desglosa raster por grupo y lista sus funciones con más tiempo propio', () => {
    const text = report();

    expect(text).toMatch(/cobertura y barrido\s+20\.0 %/);
    expect(text).toMatch(/ordenación de aristas\s+10\.0 %/);
    expect(text).toMatch(/composición y relleno\s+10\.0 %/);
    expect(text).toMatch(/processBand\s+kernel-sweep\.ts\s+20\.0\s+50\.0 %\s+texto/);
  });

  test('el documento postscript informa de #33 y no entra en la mediana de los normales', () => {
    const special: DocumentMeasurement = {
      ...TEXT,
      label: 'postscript',
      set: 'postscript',
      totals: { ...TOTALS, page: new Map([['postscript', 1]]), rasterFunctions: [] },
    };

    const text = report([TEXT, special]);

    expect(text).toMatch(/#33[^\n]+12\.5 %\s+12\.5 %\s+texto\s+50\.0 %/);
  });

  test('sin muestras de página no inventa el reparto y lo señala', () => {
    const lost = { ...TEXT, totals: EMPTY_TOTALS, profiles: { valid: 0, total: 5 } };

    const text = report([lost]);

    expect(text).toMatch(/texto\s+200\.0\s+10\.0\s+20\.0\s+—\s+—\s+—\s+—\s+70\.0/);
    expect(text).toContain('Aviso: texto no tiene ningún perfil utilizable');
    expect(text).toContain('0 de 5');
    expect(documentsWithoutMeasurement([TEXT, lost])).toEqual(['texto']);
  });

  test('un documento sin ninguna ejecución válida también hace fallar la orden', () => {
    const lost = { ...TEXT, label: 'roto', runs: [], failures: 21 };

    expect(documentsWithoutMeasurement([TEXT, lost])).toEqual(['roto']);
  });

  test('dice de forma visible que un documento sale dibujado en parte', () => {
    const text = report([{ ...TEXT, runs: [], partials: 25 }]);

    expect(text).toContain('Aviso: texto salió dibujado en parte en 25 lanzamientos');
  });

  test('avisa cuando el equipo está cargado', () => {
    expect(report([TEXT], 0.5)).not.toContain('Aviso: equipo cargado');
    expect(report([TEXT], 6)).toContain('Aviso: equipo cargado');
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
