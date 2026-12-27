import { percentText } from '../arena/format-report.ts';
import { formatTable } from '../arena/table.ts';
import { median } from '../arena/report.ts';
import type { Group, ProfileTotals } from './profile.ts';
import { spread } from './statistics.ts';

export type ColdRun = {
  readonly wall: number;
  readonly open: number;
  readonly page: number;
};

export type DocumentMeasurement = {
  readonly label: string;
  readonly fromCorpus: boolean;
  readonly runs: readonly ColdRun[];
  readonly failures: number;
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

type Ceiling = {
  readonly issue: string;
  readonly milliseconds: (document: DocumentMeasurement) => number | undefined;
};

const CEILINGS: readonly Ceiling[] = [
  {
    issue: '#31 · WebAssembly en raster (raster)',
    milliseconds: (document) => pageEstimate(document, ['raster']),
  },
  {
    issue: '#32 · varios núcleos (raster y render)',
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

function medianOf(document: DocumentMeasurement, value: (run: ColdRun) => number) {
  return spread(document.runs.map(value))?.median;
}

function pageEstimate(document: DocumentMeasurement, groups: readonly Group[]): number | undefined {
  const page = medianOf(document, (run) => run.page);
  const fraction = share(document.totals.page, groups);
  if (page === undefined || fraction === undefined) return undefined;
  return page * fraction * MILLISECONDS;
}

function postscriptEstimate(document: DocumentMeasurement): number | undefined {
  const inPage = pageEstimate(document, ['postscript']);
  if (inPage === undefined) return undefined;
  const open = medianOf(document, (run) => run.open) ?? 0;
  return inPage + (share(document.totals.open, ['postscript']) ?? 0) * open * MILLISECONDS;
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
    const rest =
      startup === undefined
        ? undefined
        : medianOf(document, (run) => run.wall - run.open - run.page - startup);
    return [
      document.label,
      milliseconds(startup),
      milliseconds(medianOf(document, (run) => run.open)),
      ...BUCKETS.map((groups) => fixed(pageEstimate(document, groups))),
      milliseconds(rest),
    ];
  });
  return documentTable(
    [
      'Documento',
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
    ...MODULE_COLUMNS.map(([, groups]) => {
      const fraction = share(document.totals.page, groups);
      return fraction === undefined ? DASH : percentText(fraction, 1);
    }),
  ]);
  return documentTable(['Documento', ...MODULE_COLUMNS.map(([header]) => header)], rows);
}

function ceilingRow(report: ColdReport, ceiling: Ceiling) {
  const shares: { readonly label: string; readonly fraction: number }[] = [];
  for (const document of report.documents.filter((entry) => entry.fromCorpus)) {
    const part = ceiling.milliseconds(document);
    const wall = medianOf(document, (run) => run.wall);
    if (part === undefined || wall === undefined) continue;
    shares.push({ label: document.label, fraction: part / (wall * MILLISECONDS) });
  }
  if (shares.length === 0) {
    return { typical: -1, cells: [ceiling.issue, DASH, DASH, DASH] };
  }
  const typical = median(shares.map((entry) => entry.fraction));
  const top = shares.reduce((best, entry) => (entry.fraction > best.fraction ? entry : best));
  return {
    typical,
    cells: [ceiling.issue, percentText(typical, 1), percentText(top.fraction, 1), top.label],
  };
}

function ceilingTable(report: ColdReport): string {
  const rows = CEILINGS.map((ceiling) => ceilingRow(report, ceiling))
    .sort((left, right) => right.typical - left.typical)
    .map((row) => row.cells);
  return formatTable(
    ['Issue (parte que puede tocar)', 'Mediana entre documentos', 'Máximo', 'Documento del máximo'],
    rows,
    ['left', 'right', 'right', 'left'],
  );
}

function warnings(report: ColdReport): readonly string[] {
  const lines: string[] = [];
  const load = Math.max(report.loadStart, report.loadEnd);
  if (load >= report.processorCount * BUSY_LOAD_FRACTION) {
    lines.push(
      'Aviso: equipo cargado; los tiempos son orientativos. Repite con el equipo en calma.',
    );
  }
  for (const document of report.documents) {
    if (document.failures > 0) {
      lines.push(`Aviso: ${document.label} falló en ${document.failures} lanzamientos.`);
    }
  }
  return lines;
}

export function formatColdReport(report: ColdReport): string {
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
    'Arranque y apertura: medidos (proceso sin PDF y tiempo de «abrir»).',
    `* Estimado: la mediana medida de «página» repartida según ${report.profileRuns} perfiles por documento de un binario compilado con mapa de fuentes.`,
    'La interpretación incluye el color por píxel que calcula content (degradados y muestras de imagen).',
    '** Derivado: pared − abrir − página − arranque; incluye leer argumentos, escribir el PPM y salir.',
    '',
    'Reparto estimado del tiempo de «página» por módulo de src/:',
    moduleTable(report),
    '',
    'Techo de cada tarea de velocidad, en % de la pared (documentos del conjunto fijo):',
    ceilingTable(report),
    'El techo es lo que se ahorraría si esa parte costara cero, sin contar compilar WebAssembly ni arrancar workers: la ganancia real es menor.',
  ].join('\n')}\n`;
}
