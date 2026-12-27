import { percentText } from '../arena/format-report.ts';
import { formatTable } from '../arena/table.ts';
import { median } from '../arena/report.ts';
import type { ColdRun } from './draw.ts';
import type { Group, ProfileTotals } from './profile.ts';
import {
  rasterArea,
  rasterAreaTable,
  rasterFunctionTable,
  type RasterShare,
} from './raster-tables.ts';
import { spread } from './statistics.ts';

export type DocumentSet = 'normal' | 'postscript' | 'extra';

export type DocumentMeasurement = {
  readonly label: string;
  readonly set: DocumentSet;
  readonly runs: readonly ColdRun[];
  readonly failures: number;
  readonly partials: number;
  readonly profiles: { readonly valid: number; readonly total: number };
  readonly totals: ProfileTotals;
};

export type ColdReport = {
  readonly machine: string;
  readonly bunVersion: string;
  readonly longSide: number;
  readonly loadStart: number;
  readonly loadEnd: number;
  readonly processorCount: number;
  readonly profileRuns: number;
  readonly startup: readonly number[];
  readonly firstLaunchSeconds: number;
  readonly documents: readonly DocumentMeasurement[];
};

const MILLISECONDS = 1000;
const DECIMALS = 1;
const BUSY_LOAD_FRACTION = 0.35;
const DASH = '—';

const PIXELS: readonly Group[] = ['raster', 'render'];
const BUCKETS: readonly (readonly Group[])[] = [
  ['content', 'postscript', 'cos', 'filters', 'fonts'],
  ['images'],
  PIXELS,
  ['gc', 'engine', 'cli'],
];

const MODULE_COLUMNS: readonly (readonly [header: string, groups: readonly Group[]])[] = [
  ['content', ['content']],
  ['PostScript', ['postscript']],
  ['cos', ['cos']],
  ['filters', ['filters']],
  ['fonts', ['fonts']],
  ['images', ['images']],
  ['raster', ['raster']],
  ['render', ['render']],
  ['motor y GC', ['gc', 'engine', 'cli']],
];

const CEILING_AREAS = ['cobertura y barrido', 'composición y relleno'] as const;

type Ceiling = {
  readonly issue: string;
  readonly milliseconds: (document: DocumentMeasurement) => number | undefined;
};

const CEILINGS: readonly Ceiling[] = [
  {
    issue: '#31 · WebAssembly en raster (cobertura, barrido, composición y relleno)',
    milliseconds: coverageEstimate,
  },
  {
    issue: '#32 · varios núcleos (todo raster y render)',
    milliseconds: (document) => pageEstimate(document, PIXELS),
  },
  {
    issue: '#33 · funciones PostScript (calculator-*)',
    milliseconds: postscriptEstimate,
  },
];

function total(times: ReadonlyMap<Group, number>): number {
  let sum = 0;
  for (const value of times.values()) sum += value;
  return sum;
}

function share(times: ReadonlyMap<Group, number>, groups: readonly Group[]): number | undefined {
  const whole = total(times);
  if (whole === 0) return undefined;
  return groups.reduce((sum, group) => sum + (times.get(group) ?? 0), 0) / whole;
}

function medianWallRun(document: DocumentMeasurement): ColdRun | undefined {
  const sorted = [...document.runs].sort((left, right) => left.wall - right.wall);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

function pageEstimate(document: DocumentMeasurement, groups: readonly Group[]): number | undefined {
  const run = medianWallRun(document);
  const fraction = share(document.totals.page, groups);
  if (run === undefined || fraction === undefined) return undefined;
  return run.page * fraction * MILLISECONDS;
}

function coverageEstimate(document: DocumentMeasurement): number | undefined {
  const run = medianWallRun(document);
  const whole = total(document.totals.page);
  if (run === undefined || whole === 0) return undefined;
  let micros = 0;
  for (const entry of document.totals.rasterFunctions) {
    const area = rasterArea(entry.file);
    if (CEILING_AREAS.some((counted) => counted === area)) micros += entry.micros;
  }
  return (micros / whole) * run.page * MILLISECONDS;
}

function postscriptEstimate(document: DocumentMeasurement): number | undefined {
  const run = medianWallRun(document);
  const inPage = pageEstimate(document, ['postscript']);
  if (run === undefined || inPage === undefined) return undefined;
  return inPage + (share(document.totals.open, ['postscript']) ?? 0) * run.open * MILLISECONDS;
}

function fixed(value: number | undefined): string {
  return value === undefined ? DASH : value.toFixed(DECIMALS);
}

function milliseconds(seconds: number | undefined): string {
  return fixed(seconds === undefined ? undefined : seconds * MILLISECONDS);
}

function spreadCells(seconds: readonly number[]): readonly string[] {
  const values = spread(seconds);
  return [values?.median, values?.worst, values?.interquartile].map(milliseconds);
}

function documentTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const alignments = headers.map((_, column) => (column === 0 ? 'left' : 'right'));
  return formatTable(headers, rows, alignments);
}

function totalsTable(report: ColdReport): string {
  const headers = ['Documento'];
  for (const name of ['pared', 'abrir', 'página']) {
    headers.push(`${name} med.`, `${name} peor`, `${name} RIC`);
  }
  const rows = report.documents.map((document) => [
    document.label,
    ...spreadCells(document.runs.map((run) => run.wall)),
    ...spreadCells(document.runs.map((run) => run.open)),
    ...spreadCells(document.runs.map((run) => run.page)),
  ]);
  rows.push(['arranque (sin PDF)', ...spreadCells(report.startup), ...new Array(6).fill(DASH)]);
  return documentTable(headers, rows);
}

function splitTable(report: ColdReport): string {
  const startup = spread(report.startup)?.median;
  const rows = report.documents.map((document) => {
    const run = medianWallRun(document);
    const rest =
      run === undefined || startup === undefined
        ? undefined
        : run.wall - run.open - run.page - startup;
    return [
      document.label,
      milliseconds(run?.wall),
      milliseconds(startup),
      milliseconds(run?.open),
      ...BUCKETS.map((groups) => fixed(pageEstimate(document, groups))),
      milliseconds(rest),
    ];
  });
  return documentTable(
    [
      'Documento',
      'Pared',
      'Arranque',
      'Apertura',
      'Interpretación*',
      'Imágenes*',
      'Píxeles*',
      'Motor y GC*',
      'Escritura y resto**',
    ],
    rows,
  );
}

function moduleTable(report: ColdReport): string {
  const rows = report.documents.map((document) => [
    document.label,
    `${document.profiles.valid} de ${document.profiles.total}`,
    ...MODULE_COLUMNS.map(([, groups]) => {
      const fraction = share(document.totals.page, groups);
      return fraction === undefined ? DASH : percentText(fraction, 1);
    }),
  ]);
  const headers = ['Documento', 'Perfiles válidos', ...MODULE_COLUMNS.map(([header]) => header)];
  return documentTable(headers, rows);
}

function rasterShare(document: DocumentMeasurement): RasterShare {
  const run = medianWallRun(document);
  return {
    label: document.label,
    pageMicros: total(document.totals.page),
    pageMilliseconds: run === undefined ? undefined : run.page * MILLISECONDS,
    functions: document.totals.rasterFunctions,
  };
}

function wallShare(document: DocumentMeasurement, ceiling: Ceiling): number | undefined {
  const part = ceiling.milliseconds(document);
  const run = medianWallRun(document);
  return part === undefined || run === undefined ? undefined : part / (run.wall * MILLISECONDS);
}

function ceilingRow(report: ColdReport, ceiling: Ceiling) {
  const shares: { readonly label: string; readonly fraction: number }[] = [];
  for (const document of report.documents.filter((entry) => entry.set === 'normal')) {
    const fraction = wallShare(document, ceiling);
    if (fraction !== undefined) shares.push({ label: document.label, fraction });
  }
  const special = report.documents.find((entry) => entry.set === 'postscript');
  const inSpecial = special === undefined ? undefined : wallShare(special, ceiling);
  const specialCell = inSpecial === undefined ? DASH : percentText(inSpecial, 1);
  if (shares.length === 0) {
    return { typical: -1, cells: [ceiling.issue, DASH, DASH, DASH, specialCell] };
  }
  const typical = median(shares.map((entry) => entry.fraction));
  const top = shares.reduce((best, entry) => (entry.fraction > best.fraction ? entry : best));
  const cells = [
    ceiling.issue,
    percentText(typical, 1),
    percentText(top.fraction, 1),
    top.label,
    specialCell,
  ];
  return { typical, cells };
}

function ceilingTable(report: ColdReport): string {
  return formatTable(
    [
      'Issue (parte que puede tocar)',
      'Mediana de los normales',
      'Máximo',
      'Documento del máximo',
      'En «postscript»',
    ],
    CEILINGS.map((ceiling) => ceilingRow(report, ceiling))
      .sort((left, right) => right.typical - left.typical)
      .map((row) => row.cells),
    ['left', 'right', 'right', 'left', 'right'],
  );
}

export function documentsWithoutMeasurement(
  documents: readonly DocumentMeasurement[],
): readonly string[] {
  return documents
    .filter((document) => document.runs.length === 0 || document.profiles.valid === 0)
    .map((document) => document.label);
}

function warnings(report: ColdReport): readonly string[] {
  const lines: string[] = [];
  const load = Math.max(report.loadStart, report.loadEnd);
  if (load >= report.processorCount * BUSY_LOAD_FRACTION) {
    lines.push(
      'Aviso: equipo cargado; los tiempos son orientativos. Repite con el equipo en calma.',
    );
  }
  for (const { label, partials, failures, profiles } of report.documents) {
    if (partials > 0) {
      lines.push(
        `Aviso: ${label} salió dibujado en parte en ${partials} lanzamientos sin instrumentar (presupuesto agotado); no cuentan.`,
      );
    }
    if (failures > 0) lines.push(`Aviso: ${label} falló en ${failures} lanzamientos.`);
    if (profiles.valid === 0) {
      lines.push(
        `Aviso: ${label} no tiene ningún perfil utilizable (parcial, fallido o sin mapa de fuentes): su reparto no se estima.`,
      );
    }
  }
  return lines;
}

export function formatColdReport(report: ColdReport): string {
  const normals = report.documents.filter((document) => document.set === 'normal');
  return `${[
    'Tiempo en frío — TartesoPDF',
    `Máquina: ${report.machine}`,
    `Bun: ${report.bunVersion}`,
    `Lado: ${report.longSide} px, página 1 de cada documento`,
    `Carga media: ${report.loadStart.toFixed(DECIMALS)} al empezar y ${report.loadEnd.toFixed(DECIMALS)} al acabar, con ${report.processorCount} núcleos`,
    `Primer lanzamiento tras compilar (fuera de las tablas): ${milliseconds(report.firstLaunchSeconds)} ms`,
    ...warnings(report),
    '',
    `Tiempos medidos en ms (dist/tartesopdf sin instrumentar, ${report.startup.length} procesos nuevos por fila, uno cada vez; RIC: recorrido intercuartílico):`,
    totalsTable(report),
    '',
    'Reparto de una ejecución en frío, en ms:',
    splitTable(report),
    'Cada fila descompone una sola ejecución, la de pared mediana (la inferior de las dos centrales si son pares). Pared y apertura son suyas; arranque es la mediana del proceso sin PDF, que es otra ejecución.',
    `* Estimado: el tiempo de «página» de esa ejecución repartido según hasta ${report.profileRuns} perfiles de un binario compilado con mapa de fuentes.`,
    'La interpretación incluye el color por píxel que calcula content (degradados y muestras de imagen).',
    '** Derivado: pared − apertura − página − arranque; incluye leer argumentos, escribir el PPM y salir.',
    '',
    'Reparto estimado del tiempo de «página» por módulo de src/:',
    moduleTable(report),
    '',
    'Reparto estimado de raster por grupo de ficheros, en % del tiempo de «página»:',
    rasterAreaTable(report.documents.map(rasterShare)),
    '',
    'Funciones de raster con más tiempo propio en los documentos normales (estimado; incluye los nativos que llaman):',
    rasterFunctionTable(normals.map(rasterShare)),
    '',
    'Techo de cada tarea de velocidad, en % de la pared:',
    ceilingTable(report),
    'El techo es lo que se ahorraría si esa parte costara cero, sin contar compilar WebAssembly ni arrancar workers: la ganancia real es menor.',
    '#32 contiene a #31 por construcción (raster y render incluyen cobertura y composición): comparar sus dos techos no dice cuál va antes.',
  ].join('\n')}\n`;
}
