import { describe, expect, test } from 'bun:test';
import {
  ArenaReportError,
  countClasses,
  extractOutputMessages,
  median,
  parseCompareRows,
  parseCorpusIndex,
  parseProtocolTimings,
  rankMessages,
  resolvePageResults,
  spreadPageIndexes,
  tallyByType,
  tallyByWrapper,
  worst,
} from './arena/report.ts';
import { formatTable } from './arena/table.ts';

const INDEX_JSON = JSON.stringify({
  semilla: 525608750,
  lado: 488,
  paginas: [
    { tipos: ['relleno', 'trazo', 'texto'], envoltorio: 'normal', umbral: 0.025, visible: 0.05 },
    { tipos: ['texto', 'texto', 'imagen'], envoltorio: 'lzw', umbral: 0.045, visible: 0.08 },
    { tipos: ['texto', 'imagen', 'axial'], envoltorio: 'normal', umbral: 0.025, visible: 0.06 },
  ],
});

function compareLine(page: number, pageClass: string, distinct: number | null): string {
  return JSON.stringify({ pagina: page, clase: pageClass, distintos: distinct });
}

describe('median y worst', () => {
  test('mediana con un número impar de valores toma el central', () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  test('mediana con un número par de valores promedia los dos centrales', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([10, 20])).toBe(15);
  });

  test('la mediana no altera la lista original', () => {
    const values = [5, 1, 3];
    median(values);
    expect(values).toEqual([5, 1, 3]);
  });

  test('peor devuelve el mayor valor', () => {
    expect(worst([0.5, 2.1, 1.3])).toBe(2.1);
  });

  test('mediana y peor rechazan una lista vacía', () => {
    expect(() => median([])).toThrow(ArenaReportError);
    expect(() => worst([])).toThrow(ArenaReportError);
  });
});

describe('parseCorpusIndex', () => {
  test('lee semilla, lado y las páginas con sus tipos, envoltorio y umbral', () => {
    const index = parseCorpusIndex(INDEX_JSON);
    expect(index.seed).toBe(525608750);
    expect(index.side).toBe(488);
    expect(index.pages).toEqual([
      { types: ['relleno', 'trazo', 'texto'], wrapper: 'normal', threshold: 0.025 },
      { types: ['texto', 'texto', 'imagen'], wrapper: 'lzw', threshold: 0.045 },
      { types: ['texto', 'imagen', 'axial'], wrapper: 'normal', threshold: 0.025 },
    ]);
  });

  test.each([
    ['no es JSON', 'esto no es json'],
    ['raíz que no es objeto', '[]'],
    ['sin semilla', JSON.stringify({ lado: 488, paginas: [] })],
    ['semilla no numérica', JSON.stringify({ semilla: '1', lado: 488, paginas: [] })],
    ['lado cero', JSON.stringify({ semilla: 1, lado: 0, paginas: [] })],
    ['páginas que no son lista', JSON.stringify({ semilla: 1, lado: 488, paginas: {} })],
    [
      'página sin tipos',
      JSON.stringify({ semilla: 1, lado: 488, paginas: [{ envoltorio: 'normal', umbral: 0.025 }] }),
    ],
    [
      'tipos que no son lista',
      JSON.stringify({
        semilla: 1,
        lado: 488,
        paginas: [{ tipos: 'texto', envoltorio: 'normal', umbral: 0.025 }],
      }),
    ],
    [
      'tipo vacío',
      JSON.stringify({
        semilla: 1,
        lado: 488,
        paginas: [{ tipos: ['texto', ''], envoltorio: 'normal', umbral: 0.025 }],
      }),
    ],
    [
      'envoltorio vacío',
      JSON.stringify({
        semilla: 1,
        lado: 488,
        paginas: [{ tipos: ['texto'], envoltorio: '', umbral: 0.025 }],
      }),
    ],
    [
      'umbral fuera de rango',
      JSON.stringify({
        semilla: 1,
        lado: 488,
        paginas: [{ tipos: ['texto'], envoltorio: 'normal', umbral: 1.5 }],
      }),
    ],
  ])('rechaza un índice mal formado: %s', (_nombre, raw) => {
    expect(() => parseCorpusIndex(raw)).toThrow(ArenaReportError);
  });
});

describe('parseCompareRows', () => {
  test('lee las líneas no vacías con página, clase y bloques distintos', () => {
    const raw = [
      compareLine(0, 'bien', 1.25),
      '',
      compareLine(1, 'mal', 12.5),
      compareLine(2, 'blanco', 100.0),
      compareLine(3, 'error', null),
    ].join('\n');
    expect(parseCompareRows(raw)).toEqual([
      { page: 0, pageClass: 'bien', distinct: 1.25 },
      { page: 1, pageClass: 'mal', distinct: 12.5 },
      { page: 2, pageClass: 'blanco', distinct: 100 },
      { page: 3, pageClass: 'error', distinct: null },
    ]);
  });

  test.each([
    ['JSON roto', '{'],
    ['raíz que no es objeto', '[]'],
    ['página no entera', JSON.stringify({ pagina: 1.5, clase: 'bien', distintos: 1 })],
    ['página negativa', JSON.stringify({ pagina: -1, clase: 'bien', distintos: 1 })],
    ['clase desconocida', JSON.stringify({ pagina: 0, clase: 'regular', distintos: 1 })],
    ['clase cierre en compare.py', JSON.stringify({ pagina: 0, clase: 'cierre', distintos: null })],
    ['error con bloques distintos', JSON.stringify({ pagina: 0, clase: 'error', distintos: 0 })],
    ['bien sin bloques distintos', JSON.stringify({ pagina: 0, clase: 'bien', distintos: null })],
    ['bloques distintos negativos', JSON.stringify({ pagina: 0, clase: 'mal', distintos: -1 })],
    [
      'bloques distintos mayores de 100',
      JSON.stringify({ pagina: 0, clase: 'mal', distintos: 101 }),
    ],
  ])('rechaza un resultado mal formado: %s', (_nombre, line) => {
    expect(() => parseCompareRows(line)).toThrow(ArenaReportError);
  });
});

describe('resolvePageResults', () => {
  test('ordena por página y sustituye la clase por cierre o cuelgue', () => {
    const rows = parseCompareRows(
      [compareLine(2, 'bien', 0.5), compareLine(0, 'error', null), compareLine(1, 'mal', 30)].join(
        '\n',
      ),
    );
    const outcomes = new Map<number, 'cierre' | 'cuelgue'>([
      [0, 'cierre'],
      [1, 'cuelgue'],
    ]);
    expect(resolvePageResults(3, rows, outcomes)).toEqual([
      { page: 0, pageClass: 'cierre', distinct: null },
      { page: 1, pageClass: 'cuelgue', distinct: null },
      { page: 2, pageClass: 'bien', distinct: 0.5 },
    ]);
  });

  test('rechaza resultados a los que les falta una página', () => {
    const rows = parseCompareRows(
      [compareLine(0, 'bien', 0.5), compareLine(2, 'bien', 0.5)].join('\n'),
    );
    expect(() => resolvePageResults(3, rows, new Map<number, 'cierre' | 'cuelgue'>())).toThrow(
      /falta.*1/,
    );
  });

  test('rechaza resultados con una página repetida', () => {
    const rows = parseCompareRows(
      [compareLine(0, 'bien', 0.5), compareLine(1, 'bien', 0.5), compareLine(1, 'mal', 9)].join(
        '\n',
      ),
    );
    expect(() => resolvePageResults(2, rows, new Map<number, 'cierre' | 'cuelgue'>())).toThrow(
      /repetida/,
    );
  });

  test('rechaza una página que no existe en el corpus', () => {
    const rows = parseCompareRows(
      [compareLine(0, 'bien', 0.5), compareLine(5, 'bien', 0.5)].join('\n'),
    );
    expect(() => resolvePageResults(2, rows, new Map<number, 'cierre' | 'cuelgue'>())).toThrow(
      /no existe/,
    );
  });
});

describe('recuentos y agrupación', () => {
  const index = parseCorpusIndex(INDEX_JSON);

  function results(classes: readonly ('bien' | 'mal' | 'blanco' | 'error')[]) {
    return resolvePageResults(
      index.pages.length,
      parseCompareRows(
        classes
          .map((pageClass, page) => compareLine(page, pageClass, pageClass === 'error' ? null : 1))
          .join('\n'),
      ),
      new Map<number, 'cierre' | 'cuelgue'>(),
    );
  }

  test('cuenta las páginas de cada clase, incluidas las que están a cero', () => {
    expect(countClasses(results(['bien', 'mal', 'bien']))).toEqual({
      bien: 2,
      mal: 1,
      blanco: 0,
      error: 0,
      cierre: 0,
      cuelgue: 0,
    });
  });

  test('agrupa por elemento una página con tres tipos y cuenta una vez el tipo repetido', () => {
    expect(tallyByType(index, results(['bien', 'mal', 'mal']))).toEqual([
      { name: 'axial', correct: 0, total: 1 },
      { name: 'imagen', correct: 0, total: 2 },
      { name: 'texto', correct: 1, total: 3 },
      { name: 'relleno', correct: 1, total: 1 },
      { name: 'trazo', correct: 1, total: 1 },
    ]);
  });

  test('agrupa por envoltorio como bien de total, de peor a mejor', () => {
    expect(tallyByWrapper(index, results(['bien', 'mal', 'mal']))).toEqual([
      { name: 'lzw', correct: 0, total: 1 },
      { name: 'normal', correct: 1, total: 2 },
    ]);
  });

  test('los cierres y cuelgues no cuentan como bien en la agrupación', () => {
    const rows = parseCompareRows(
      [
        compareLine(0, 'error', null),
        compareLine(1, 'bien', 0.2),
        compareLine(2, 'bien', 0.2),
      ].join('\n'),
    );
    const resolved = resolvePageResults(3, rows, new Map([[0, 'cuelgue']]));
    expect(tallyByWrapper(index, resolved)).toEqual([
      { name: 'normal', correct: 1, total: 2 },
      { name: 'lzw', correct: 1, total: 1 },
    ]);
  });
});

describe('formatTable', () => {
  test('alinea columnas con tildes y números', () => {
    const table = formatTable(
      ['Página', 'Corrección', 'Mediana (s)'],
      [
        ['10', '100,0 %', '0,123'],
        ['9', '12,5 %', '0,456'],
      ],
      ['right', 'right', 'right'],
    );
    const lines = table.split('\n');
    expect(lines).toEqual([
      'Página  Corrección  Mediana (s)',
      '    10     100,0 %        0,123',
      '     9      12,5 %        0,456',
    ]);
    expect(new Set(lines.map((line) => line.length)).size).toBe(1);
  });

  test('alinea a la izquierda los nombres con tilde y separa con dos espacios', () => {
    const table = formatTable(
      ['Elemento', 'Bien de total'],
      [
        ['función', '1 de 2'],
        ['texto', '2 de 2'],
      ],
      ['left', 'left'],
    );
    const lines = table.split('\n');
    expect(lines).toEqual(['Elemento  Bien de total', 'función   1 de 2', 'texto     2 de 2']);
    expect(lines.map((line) => line[10])).toEqual(['B', '1', '2']);
  });

  test('rechaza filas con un número de columnas distinto del de cabeceras', () => {
    expect(() => formatTable(['A', 'B'], [['1']], ['left', 'left'])).toThrow(ArenaReportError);
    expect(() => formatTable(['A'], [['1']], ['left', 'right'])).toThrow(ArenaReportError);
  });
});

describe('mensajes y tiempos del protocolo', () => {
  test('extrae errores de eventos y resume los problemas de stderr', () => {
    const stdout = [
      JSON.stringify({ paso: 'motor', nombre: 'TartesoPDF', version: '0.0.0' }),
      JSON.stringify({ paso: 'pagina', n: 1, error: 'la página 1 no existe' }),
    ].join('\n');
    const stderr =
      'página 1: 2 problemas; el primero: Operador desconocido: operadorRaro\naviso suelto\n';
    expect(extractOutputMessages(stdout, stderr)).toEqual([
      'la página 1 no existe',
      'Operador desconocido: operadorRaro',
      'aviso suelto',
    ]);
  });

  test('ordena los mensajes por veces repetidos y respeta el límite', () => {
    expect(rankMessages(['b', 'a', 'b', 'c', 'b', 'a'], 2)).toEqual([
      { message: 'b', count: 3 },
      { message: 'a', count: 2 },
    ]);
  });

  test('lee los segundos de abrir y pagina del protocolo', () => {
    const stdout = [
      JSON.stringify({ paso: 'motor', nombre: 'TartesoPDF', version: '0.0.0' }),
      JSON.stringify({ paso: 'abrir', s: 0.012, paginas: 50 }),
      JSON.stringify({ paso: 'pagina', n: 1, s: 0.034, pt: [100, 100], px: [100, 100] }),
    ].join('\n');
    expect(parseProtocolTimings(stdout)).toEqual({ openSeconds: 0.012, pageSeconds: 0.034 });
  });

  test('sin eventos válidos devuelve los tiempos sin definir', () => {
    expect(parseProtocolTimings('no es json\n{"paso":"abrir","error":"roto"}')).toEqual({
      openSeconds: undefined,
      pageSeconds: undefined,
    });
  });
});

describe('spreadPageIndexes', () => {
  test('reparte las páginas por posición e incluye la primera y la última', () => {
    expect(spreadPageIndexes(320, 4)).toEqual([0, 106, 213, 319]);
  });

  test('con una sola página elige la primera', () => {
    expect(spreadPageIndexes(10, 1)).toEqual([0]);
  });

  test('rechaza cantidades que no se pueden repartir', () => {
    expect(() => spreadPageIndexes(0, 4)).toThrow(ArenaReportError);
    expect(() => spreadPageIndexes(10, 0)).toThrow(ArenaReportError);
    expect(() => spreadPageIndexes(2, 4)).toThrow(ArenaReportError);
  });
});
