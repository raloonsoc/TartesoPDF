import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import {
  CLASSES,
  type CompareRow,
  type CorpusIndex,
  countClasses,
  extractOutputMessages,
  formatTable,
  median,
  type PageClass,
  parseCompareRows,
  parseCorpusIndex,
  parseProtocolTimings,
  rankMessages,
  type RunOutcome,
  resolvePageResults,
  spreadPageIndexes,
  type Tally,
  tallyByType,
  tallyByWrapper,
  worst,
} from './report.ts';

const ARENA_CORPUS_DIR = join('out', 'corrientes');
const ARENA_INDEX_FILE = 'indice.json';
const ARENA_GENERATOR = 'corrientes.py';
const DOCUMENTED_SEED = 525608750;
const BINARY_PATH = resolve(import.meta.dir, '../../dist/tartesopdf');
const COMPARE_SCRIPT = resolve(import.meta.dir, 'compare.py');
const TIMING_PREFIX = 'tiempo';
const PAGE_LIMIT_MS = 30_000;
const COMPARE_LIMIT_MS = 120_000;
const CONCURRENCY = 4;
const TIMING_PAGE_COUNT = 4;
const TIMING_RUNS = 15;
const KILL_GRACE_MS = 3_000;
const MILLISECONDS_PER_SECOND = 1_000;
const SECOND_DECIMALS = 3;
const PERCENT_FACTOR = 100;
const PERCENT_DECIMALS = 1;
const MAX_MESSAGE_KINDS = 10;
const PAGE_DIGITS = 2;
const BYTES_PER_GIB = 2 ** 30;
const MINIMAL_EXIT_CODE = 2;
const DASH = '—';

class MeasureError extends Error {
  override readonly name = 'MeasureError';
}

type ProcessResult = {
  readonly exitCode: number | null;
  readonly signaled: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly wallSeconds: number;
};

type DrawMeasurement = {
  readonly wallSeconds: number;
  readonly openSeconds: number | undefined;
  readonly pageSeconds: number | undefined;
  readonly outcome: RunOutcome | undefined;
};

type TimingGroup = {
  readonly label: string;
  readonly wall: readonly number[];
  readonly open: readonly number[];
  readonly page: readonly number[];
};

type TimingMeasurements = {
  readonly groups: readonly TimingGroup[];
  readonly minimal: TimingGroup;
  readonly firstLaunchSeconds: number;
  readonly failedDraws: number;
  readonly unexpectedMinimalExits: number;
};

type ScoreMeasurements = {
  readonly outcomes: ReadonlyMap<number, RunOutcome>;
  readonly messages: readonly string[];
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

function pageName(page: number): string {
  return `p${String(page).padStart(PAGE_DIGITS, '0')}`;
}

function crashOutcome(result: ProcessResult): RunOutcome | undefined {
  if (result.timedOut) return 'cuelgue';
  if (result.signaled || result.exitCode === null || result.exitCode < 0) {
    return 'cierre';
  }
  return undefined;
}

async function runProcess(args: readonly string[], limitMs: number): Promise<ProcessResult> {
  const start = performance.now();
  const child = Bun.spawn([...args], { stdout: 'pipe', stderr: 'pipe' });
  const stdoutPromise = new Response(child.stdout).text();
  const stderrPromise = new Response(child.stderr).text();
  let timedOut = false;
  let forceTimer: ReturnType<typeof setTimeout> | undefined;
  const limitTimer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    forceTimer = setTimeout(() => {
      child.kill('SIGKILL');
    }, KILL_GRACE_MS);
  }, limitMs);
  const exitCode = await child.exited;
  const wallSeconds = (performance.now() - start) / MILLISECONDS_PER_SECOND;
  clearTimeout(limitTimer);
  if (forceTimer !== undefined) clearTimeout(forceTimer);
  const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
  return {
    exitCode,
    signaled: child.signalCode !== null,
    stdout,
    stderr,
    timedOut,
    wallSeconds,
  };
}

async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failed = false;
  let failure: unknown;
  async function worker(): Promise<void> {
    while (!failed) {
      const position = next;
      next += 1;
      if (position >= items.length) return;
      const item = items[position];
      if (item === undefined) return;
      try {
        await task(item);
      } catch (error) {
        failed = true;
        failure = error;
        return;
      }
    }
  }
  const workers: Promise<void>[] = [];
  for (let index = 0; index < Math.min(concurrency, items.length); index += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);
  if (failed) throw failure;
}

async function drawPage(pdfPath: string, side: number, prefix: string): Promise<ProcessResult> {
  return runProcess([BINARY_PATH, pdfPath, String(side), prefix, '1'], PAGE_LIMIT_MS);
}

async function scorePages(
  corpusDir: string,
  index: CorpusIndex,
  ppmDirectory: string,
  tempDirectory: string,
): Promise<ScoreMeasurements> {
  const outcomes = new Map<number, RunOutcome>();
  const messages: string[] = [];
  const pages = index.pages.map((_, page) => page);
  await runPool(pages, CONCURRENCY, async (page) => {
    const name = pageName(page);
    const prefix = join(ppmDirectory, name);
    const result = await drawPage(join(corpusDir, `${name}.pdf`), index.side, prefix);
    const outcome = crashOutcome(result);
    if (outcome !== undefined) outcomes.set(page, outcome);
    const produced = `${prefix}_p1.ppm`;
    if (outcome !== undefined) {
      rmSync(produced, { force: true });
    } else if (existsSync(produced)) {
      renameSync(produced, join(ppmDirectory, `${name}.ppm`));
    }
    const stderr = result.stderr.split(tempDirectory).join('<temporal>');
    messages.push(...extractOutputMessages(result.stdout, stderr));
  });
  return { outcomes, messages };
}

function hasNumpy(python: string): boolean {
  return Bun.spawnSync([python, '-c', 'import numpy']).exitCode === 0;
}

function compareRunner(): readonly string[] {
  const python = Bun.which('python3') ?? Bun.which('python');
  if (python !== null && hasNumpy(python)) return [python];
  const uv = Bun.which('uv');
  if (uv !== null) return [uv, 'run', '--no-project', '--with', 'numpy', 'python'];
  throw new MeasureError('compare.py necesita uv o un Python con numpy instalado');
}

async function runCompare(
  arenaPath: string,
  corpusDir: string,
  ppmDirectory: string,
): Promise<readonly CompareRow[]> {
  const result = await runProcess(
    [...compareRunner(), COMPARE_SCRIPT, arenaPath, corpusDir, ppmDirectory],
    COMPARE_LIMIT_MS,
  );
  if (result.timedOut) throw new MeasureError('compare.py no ha terminado a tiempo');
  if (result.exitCode !== 0) {
    const code = result.exitCode === null ? 'desconocido' : String(result.exitCode);
    throw new MeasureError(`compare.py ha fallado (código ${code}): ${result.stderr.trim()}`);
  }
  return parseCompareRows(result.stdout);
}

async function drawTimed(pdfPath: string, side: number, prefix: string): Promise<DrawMeasurement> {
  const result = await drawPage(pdfPath, side, prefix);
  const timings = parseProtocolTimings(result.stdout);
  return {
    wallSeconds: result.wallSeconds,
    openSeconds: timings.openSeconds,
    pageSeconds: timings.pageSeconds,
    outcome: crashOutcome(result),
  };
}

async function measureTimings(
  corpusDir: string,
  index: CorpusIndex,
  tempDirectory: string,
): Promise<TimingMeasurements> {
  const samplePages = spreadPageIndexes(index.pages.length, TIMING_PAGE_COUNT);
  const timingPrefix = join(tempDirectory, TIMING_PREFIX);
  const firstPage = samplePages[0];
  if (firstPage === undefined) throw new MeasureError('no hay páginas para medir tiempos');
  const firstLaunch = await drawTimed(
    join(corpusDir, `${pageName(firstPage)}.pdf`),
    index.side,
    timingPrefix,
  );
  let failedDraws = firstLaunch.outcome === undefined ? 0 : 1;
  const groups: TimingGroup[] = [];
  for (const page of samplePages) {
    const pdfPath = join(corpusDir, `${pageName(page)}.pdf`);
    const wall: number[] = [];
    const open: number[] = [];
    const pageSeconds: number[] = [];
    for (let run = 0; run < TIMING_RUNS; run += 1) {
      const measured = await drawTimed(pdfPath, index.side, timingPrefix);
      wall.push(measured.wallSeconds);
      if (measured.openSeconds !== undefined) open.push(measured.openSeconds);
      if (measured.pageSeconds !== undefined) pageSeconds.push(measured.pageSeconds);
      if (measured.outcome !== undefined) failedDraws += 1;
    }
    groups.push({ label: pageName(page), wall, open, page: pageSeconds });
  }
  const minimalWall: number[] = [];
  let unexpectedMinimalExits = 0;
  for (let run = 0; run < TIMING_RUNS; run += 1) {
    const result = await runProcess([BINARY_PATH], PAGE_LIMIT_MS);
    minimalWall.push(result.wallSeconds);
    if (result.exitCode !== MINIMAL_EXIT_CODE) unexpectedMinimalExits += 1;
  }
  return {
    groups,
    minimal: { label: 'mínimo (sin argumentos)', wall: minimalWall, open: [], page: [] },
    firstLaunchSeconds: firstLaunch.wallSeconds,
    failedDraws,
    unexpectedMinimalExits,
  };
}

function sysctlValue(name: string): string | undefined {
  const result = Bun.spawnSync(['sysctl', '-n', name]);
  if (result.exitCode !== 0) return undefined;
  const value = result.stdout.toString().trim();
  return value.length > 0 ? value : undefined;
}

function machineDescription(): string {
  if (process.platform === 'darwin') {
    const cpu = sysctlValue('machdep.cpu.brand_string');
    const memory = sysctlValue('hw.memsize');
    const bytes = memory === undefined ? Number.NaN : Number(memory);
    if (cpu !== undefined && Number.isFinite(bytes)) {
      return `${cpu}, ${Math.floor(bytes / BYTES_PER_GIB)} GB`;
    }
  }
  const cpu = cpus()[0]?.model ?? 'CPU desconocida';
  return `${cpu}, ${Math.floor(totalmem() / BYTES_PER_GIB)} GB`;
}

function arenaCommit(arenaPath: string): string {
  const result = Bun.spawnSync(['git', '-C', arenaPath, 'rev-parse', 'HEAD']);
  if (result.exitCode !== 0) return 'desconocido';
  const commit = result.stdout.toString().trim();
  return commit.length > 0 ? commit : 'desconocido';
}

function secondsText(value: number): string {
  return value.toFixed(SECOND_DECIMALS);
}

function medianSeconds(values: readonly number[]): string {
  return values.length === 0 ? DASH : secondsText(median(values));
}

function worstSeconds(values: readonly number[]): string {
  return values.length === 0 ? DASH : secondsText(worst(values));
}

function percentText(correct: number, total: number): string {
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

function formatReport(input: ReportInput): string {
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
    `Tiempos en frío (${TIMING_RUNS} procesos nuevos por página, uno cada vez):`,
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
      `Aviso: ${input.timings.unexpectedMinimalExits} lanzamientos del proceso mínimo no salieron con código ${MINIMAL_EXIT_CODE}.`,
    );
  }
  sections.push('', problemSection(input.messages));
  return `${sections.join('\n')}\n`;
}

async function main(): Promise<number> {
  const arenaArgument = process.argv[2];
  if (arenaArgument === undefined || arenaArgument.trim().length === 0) {
    throw new MeasureError('uso: bun tests/arena/measure.ts RUTA_ARENA');
  }
  const arenaPath = resolve(arenaArgument);
  const corpusDir = join(arenaPath, ARENA_CORPUS_DIR);
  const indexPath = join(corpusDir, ARENA_INDEX_FILE);
  if (!existsSync(indexPath)) {
    throw new MeasureError(
      `falta el corpus en ${corpusDir}: genéralo con\n  cd ${arenaPath} && python3 ${ARENA_GENERATOR} --semilla ${DOCUMENTED_SEED}\ntarda unos minutos y esta medición no lo genera`,
    );
  }
  if (!existsSync(BINARY_PATH)) {
    throw new MeasureError('falta dist/tartesopdf: ejecuta `just build` antes de medir');
  }
  const index = parseCorpusIndex(readFileSync(indexPath, 'utf8'));
  const commit = arenaCommit(arenaPath);
  const machine = machineDescription();
  const tempDirectory = mkdtempSync(join(tmpdir(), 'tartesopdf-arena-'));
  try {
    const ppmDirectory = join(tempDirectory, 'ppm');
    mkdirSync(ppmDirectory);
    const scored = await scorePages(corpusDir, index, ppmDirectory, tempDirectory);
    const rows = await runCompare(arenaPath, corpusDir, ppmDirectory);
    const results = resolvePageResults(index.pages.length, rows, scored.outcomes);
    const timings = await measureTimings(corpusDir, index, tempDirectory);
    process.stdout.write(
      formatReport({
        index,
        commit,
        machine,
        classes: countClasses(results),
        types: tallyByType(index, results),
        wrappers: tallyByWrapper(index, results),
        timings,
        messages: scored.messages,
      }),
    );
    return 0;
  } finally {
    rmSync(tempDirectory, { recursive: true, force: true });
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  },
);
