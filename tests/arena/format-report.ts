import {
  CLASSES,
  type CorpusIndex,
  median,
  type PageClass,
  rankMessages,
  type Tally,
  worst,
} from './report.ts';
import { formatTable } from './table.ts';

const SECOND_DECIMALS = 3;
const LOAD_DECIMALS = 1;
const PERCENT_FACTOR = 100;
const PERCENT_DECIMALS = 1;
const MAX_MESSAGE_KINDS = 10;
const DASH = '—';

export type TimingGroup = {
  readonly label: string;
  readonly wall: readonly number[];
  readonly open: readonly number[];
  readonly page: readonly number[];
};

export type TimingMeasurements = {
  readonly runs: number;
  readonly loadAverage: number;
  readonly processorCount: number;
  readonly groups: readonly TimingGroup[];
  readonly minimal: TimingGroup;
  readonly firstLaunchSeconds: number;
  readonly failedDraws: number;
  readonly unexpectedMinimalExits: number;
};

type ReportInput = {
  readonly index: CorpusIndex;
  readonly commit: string;
  readonly machine: string;
  readonly classes: Readonly<Record<PageClass, number>>;
  readonly types: readonly Tally[];
  readonly wrappers: readonly Tally[];
  readonly timings: TimingMeasurements;
  readonly messages: readonly string[];
};

function secondsText(value: number): string {
  return value.toFixed(SECOND_DECIMALS);
}

function medianSeconds(values: readonly number[]): string {
  return values.length === 0 ? DASH : secondsText(median(values));
}

function worstSeconds(values: readonly number[]): string {
  return values.length === 0 ? DASH : secondsText(worst(values));
}

export function percentText(correct: number, total: number): string {
  if (total === 0) return DASH;
  return `${((PERCENT_FACTOR * correct) / total).toFixed(PERCENT_DECIMALS)} %`;
}

function tallyTable(labelHeader: string, tallies: readonly Tally[]): string {
  return formatTable(
    [labelHeader, 'Bien de total', '%'],
    tallies.map((entry) => [
      entry.name,
      `${entry.correct} de ${entry.total}`,
      percentText(entry.correct, entry.total),
    ]),
    ['left', 'right', 'right'],
  );
}

function timingRow(group: TimingGroup): readonly string[] {
  return [
    group.label,
    medianSeconds(group.wall),
    worstSeconds(group.wall),
    medianSeconds(group.open),
    worstSeconds(group.open),
    medianSeconds(group.page),
    worstSeconds(group.page),
  ];
}

function timingTable(timings: TimingMeasurements): string {
  const rows = timings.groups.map(timingRow);
  rows.push(timingRow(timings.minimal));
  return formatTable(
    [
      'Fichero',
      'Pared mediana (s)',
      'Pared peor (s)',
      'abrir mediana (s)',
      'abrir peor (s)',
      'página mediana (s)',
      'página peor (s)',
    ],
    rows,
    ['left', 'right', 'right', 'right', 'right', 'right', 'right'],
  );
}

function problemSection(messages: readonly string[]): string {
  const ranked = rankMessages(messages, MAX_MESSAGE_KINDS);
  if (ranked.length === 0) {
    return 'Problemas más repetidos (stderr y eventos de error):\nSin problemas en stderr ni en eventos de error.';
  }
  const table = formatTable(
    ['Veces', 'Mensaje'],
    ranked.map((entry) => [String(entry.count), entry.message]),
    ['right', 'left'],
  );
  return `Problemas más repetidos (stderr y eventos de error):\n${table}`;
}

export function formatReport(input: ReportInput): string {
  const count = input.index.pages.length;
  const correct = input.classes.bien;
  const classSummary = CLASSES.map((pageClass) => `${pageClass} ${input.classes[pageClass]}`).join(
    ', ',
  );
  const sections: string[] = [
    'Páginas corrientes — TartesoPDF',
    `Semilla: ${input.index.seed}`,
    `Lado: ${input.index.side} px`,
    `Commit de la arena: ${input.commit}`,
    `Máquina: ${input.machine}`,
    `Bun: ${Bun.version}`,
    `Nota: ${correct} de ${count} (${percentText(correct, count)})`,
    `Clases: ${classSummary}`,
    '',
    `Por elemento (de peor a mejor):\n${tallyTable('Elemento', input.types)}`,
    '',
    `Por envoltorio (de peor a mejor):\n${tallyTable('Envoltorio', input.wrappers)}`,
    '',
    `Tiempos en frío (${input.timings.runs} procesos nuevos por página, uno cada vez):`,
    `Carga media del equipo al empezar: ${input.timings.loadAverage.toFixed(LOAD_DECIMALS)} con ${input.timings.processorCount} núcleos`,
    `Primer lanzamiento tras compilar (fuera de la tabla): ${secondsText(input.timings.firstLaunchSeconds)} s`,
    timingTable(input.timings),
  ];
  if (input.timings.failedDraws > 0) {
    sections.push(
      `Aviso: ${input.timings.failedDraws} lanzamientos de tiempo terminaron en cierre o cuelgue.`,
    );
  }
  if (input.timings.unexpectedMinimalExits > 0) {
    sections.push(
      `Aviso: ${input.timings.unexpectedMinimalExits} lanzamientos del proceso mínimo no salieron con código de uso incorrecto.`,
    );
  }
  sections.push('', problemSection(input.messages));
  return `${sections.join('\n')}\n`;
}
