import { percentText } from './format-report.ts';
import {
  ArenaReportError,
  isRecord,
  isUnknownArray,
  parseJson,
  requireNonEmptyString,
  requirePositiveInteger,
  requireSafeInteger,
  type Tally,
} from './report.ts';
import { formatTable } from './table.ts';

const VERDICTS = ['bien', 'mal', 'sin_salida', 'aguanta', 'cierre', 'cuelgue', 'memoria'] as const;
type Verdict = (typeof VERDICTS)[number];

const PASSING: readonly Verdict[] = ['bien', 'aguanta'];

export type CaseResult = {
  readonly name: string;
  readonly group: string;
  readonly verdict: Verdict;
  readonly difference: number | undefined;
  readonly average: readonly number[] | undefined;
  readonly target: readonly number[] | undefined;
  readonly cells: readonly number[] | undefined;
  readonly signal: string | undefined;
  readonly stderr: string | undefined;
};

export type Suite = {
  readonly seed: number | undefined;
  readonly side: number;
  readonly limitSeconds: number;
  readonly cases: readonly CaseResult[];
};

function optionalNumber(value: unknown, context: string): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ArenaReportError(`${context} debe ser un número`);
  }
  return value;
}

function optionalString(value: unknown, context: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  return requireNonEmptyString(value, context);
}

function optionalNumbers(value: unknown, context: string): readonly number[] | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isUnknownArray(value)) throw new ArenaReportError(`${context} debe ser una lista`);
  return value.map((item) => requireSafeInteger(item, context));
}

function parseVerdict(value: unknown, context: string): Verdict {
  const verdict = VERDICTS.find((candidate) => candidate === value);
  if (verdict === undefined) throw new ArenaReportError(`${context}: clase desconocida`);
  return verdict;
}

function parseCase(value: Record<string, unknown>, context: string): CaseResult {
  return {
    name: requireNonEmptyString(value.nombre, `${context}: "nombre"`),
    group: requireNonEmptyString(value.grupo, `${context}: "grupo"`),
    verdict: parseVerdict(value.clase, context),
    difference: optionalNumber(value.dif, `${context}: "dif"`),
    average: optionalNumbers(value.medio, `${context}: "medio"`),
    target: optionalNumbers(value.objetivo, `${context}: "objetivo"`),
    cells: optionalNumbers(value.casillas, `${context}: "casillas"`),
    signal: optionalString(value.senal, `${context}: "senal"`),
    stderr: optionalString(value.stderr, `${context}: "stderr"`),
  };
}

function parseExpectedNames(value: unknown): readonly string[] {
  const context = 'línea del corpus: "casos"';
  if (!isUnknownArray(value) || value.length === 0) {
    throw new ArenaReportError(`${context} debe ser una lista no vacía`);
  }
  return value.map((item) => requireNonEmptyString(item, context));
}

function requireAnnouncedCases(expected: readonly string[], cases: readonly CaseResult[]): void {
  const pending = new Set(expected);
  const seen = new Set<string>();
  for (const { name } of cases) {
    if (seen.has(name)) throw new ArenaReportError(`caso repetido: ${name}`);
    if (!pending.delete(name)) throw new ArenaReportError(`caso no anunciado: ${name}`);
    seen.add(name);
  }
  if (pending.size > 0) {
    throw new ArenaReportError(
      `faltan ${pending.size} de ${expected.length} casos: ${[...pending].join(', ')}`,
    );
  }
}

export function parseSuiteOutput(raw: string): Suite {
  const records = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line, position) => {
      const value = parseJson(line, `línea ${position + 1} del arnés`);
      if (!isRecord(value)) {
        throw new ArenaReportError(`línea ${position + 1} del arnés: debe ser un objeto`);
      }
      return value;
    });
  const [header, ...rest] = records;
  if (header === undefined || header.tipo !== 'corpus') {
    throw new ArenaReportError('la salida del arnés no empieza por la línea del corpus');
  }
  const expected = parseExpectedNames(header.casos);
  const cases = rest.map((record, position) => parseCase(record, `caso ${position + 1}`));
  requireAnnouncedCases(expected, cases);
  return {
    seed:
      header.semilla === null
        ? undefined
        : requireSafeInteger(header.semilla, 'línea del corpus: "semilla"'),
    side: requirePositiveInteger(header.lado, 'línea del corpus: "lado"'),
    limitSeconds: requirePositiveInteger(header.limite, 'línea del corpus: "limite"'),
    cases,
  };
}

function passes(result: CaseResult): boolean {
  return PASSING.includes(result.verdict);
}

export function tallyByGroup(cases: readonly CaseResult[]): readonly Tally[] {
  const groups = new Map<string, { correct: number; total: number }>();
  for (const result of cases) {
    const entry = groups.get(result.group) ?? { correct: 0, total: 0 };
    entry.total += 1;
    if (passes(result)) entry.correct += 1;
    groups.set(result.group, entry);
  }
  return [...groups]
    .map(([name, entry]) => ({ name, ...entry }))
    .sort(
      (left, right) =>
        left.correct / left.total - right.correct / right.total ||
        left.name.localeCompare(right.name, 'es'),
    );
}

function colorText(color: readonly number[]): string {
  return `(${color.join(', ')})`;
}

function verdictCause(result: CaseResult, limitSeconds: number): string {
  switch (result.verdict) {
    case 'sin_salida':
      return 'no escribe un PPM legible';
    case 'cierre':
      return result.signal === undefined ? 'muere por una señal' : `muere por ${result.signal}`;
    case 'cuelgue':
      return `no termina en ${limitSeconds} s`;
    case 'memoria':
      return 'supera el tope de memoria';
    default:
      break;
  }
  if (result.cells !== undefined) {
    return `solo ${result.cells[0]} de ${result.cells[1]} casillas bien`;
  }
  if (result.average === undefined || result.target === undefined) return 'dibujo erróneo';
  return `color ${colorText(result.average)} en vez de ${colorText(result.target)}, diferencia ${result.difference}`;
}

export function describeCause(result: CaseResult, limitSeconds: number): string {
  const cause = verdictCause(result, limitSeconds);
  return result.stderr === undefined ? cause : `${cause}; stderr: ${result.stderr}`;
}

export function formatSuiteReport(title: string, suite: Suite): string {
  const failed = suite.cases.filter((result) => !passes(result));
  const correct = suite.cases.length - failed.length;
  const groups = formatTable(
    ['Grupo', 'Bien de total', '%'],
    tallyByGroup(suite.cases).map((entry) => [
      entry.name,
      `${entry.correct} de ${entry.total}`,
      percentText(entry.correct, entry.total),
    ]),
    ['left', 'right', 'right'],
  );
  const failures =
    failed.length === 0
      ? 'Ningún caso falla.'
      : formatTable(
          ['Caso', 'Grupo', 'Clase', 'Causa'],
          failed.map((result) => [
            result.name,
            result.group,
            result.verdict,
            describeCause(result, suite.limitSeconds),
          ]),
          ['left', 'left', 'left', 'left'],
        );
  return [
    `${title}: ${correct} de ${suite.cases.length} (${percentText(correct, suite.cases.length)})`,
    `Semilla: ${suite.seed ?? 'sin semilla'}`,
    `Lado: ${suite.side} px`,
    `Límite por caso: ${suite.limitSeconds} s`,
    '',
    `Por grupo (de peor a mejor):\n${groups}`,
    '',
    `Casos que fallan:\n${failures}`,
    '',
  ].join('\n');
}
