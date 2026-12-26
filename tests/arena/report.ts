export const CLASSES = ['bien', 'mal', 'blanco', 'error', 'cierre', 'cuelgue'] as const;
export type PageClass = (typeof CLASSES)[number];

export const COMPARE_CLASSES = ['bien', 'mal', 'blanco', 'error'] as const;
export type CompareClass = (typeof COMPARE_CLASSES)[number];

export type CorpusPage = {
  readonly types: readonly string[];
  readonly wrapper: string;
  readonly threshold: number;
};

export type CorpusIndex = {
  readonly seed: number;
  readonly side: number;
  readonly pages: readonly CorpusPage[];
};

export type CompareRow = {
  readonly page: number;
  readonly pageClass: CompareClass;
  readonly distinct: number | null;
};

export type RunOutcome = 'cierre' | 'cuelgue';

export type PageResult = {
  readonly page: number;
  readonly pageClass: PageClass;
  readonly distinct: number | null;
};

export type Tally = {
  readonly name: string;
  readonly correct: number;
  readonly total: number;
};

export type ColumnAlignment = 'left' | 'right';

export type MessageCount = {
  readonly message: string;
  readonly count: number;
};

export type ProtocolTimings = {
  readonly openSeconds: number | undefined;
  readonly pageSeconds: number | undefined;
};

export class ArenaReportError extends Error {
  override readonly name = 'ArenaReportError';
}

const PERCENT_MIN = 0;
const PERCENT_MAX = 100;
const EVEN_DIVISOR = 2;
const COLUMN_SEPARATOR = '  ';
const FIRST_PAGE = 0;
const STDERR_PROBLEM = /^página \d+: \d+ problemas?; el primero: (.+)$/;
const COMBINING_MARKS = /\p{M}/gu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function parseMaybeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function parseJson(text: string, context: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new ArenaReportError(`${context}: no es JSON válido (${error.message})`);
  }
}

function requireSafeInteger(value: unknown, context: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ArenaReportError(`${context} debe ser un número entero`);
  }
  return value;
}

function requirePositiveInteger(value: unknown, context: string): number {
  const integer = requireSafeInteger(value, context);
  if (integer <= 0) throw new ArenaReportError(`${context} debe ser mayor que cero`);
  return integer;
}

function requireFraction(value: unknown, context: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new ArenaReportError(`${context} debe ser un número entre 0 y 1`);
  }
  return value;
}

function requireNonEmptyString(value: unknown, context: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ArenaReportError(`${context} debe ser un texto no vacío`);
  }
  return value;
}

function parseTypes(value: unknown, context: string): readonly string[] {
  if (!isUnknownArray(value) || value.length === 0) {
    throw new ArenaReportError(`${context} debe ser una lista no vacía`);
  }
  const types: string[] = [];
  for (const item of value) {
    types.push(requireNonEmptyString(item, `${context}: cada tipo`));
  }
  return types;
}

function parseCorpusPage(value: unknown, position: number): CorpusPage {
  const context = `índice del corpus: página ${position}`;
  if (!isRecord(value)) throw new ArenaReportError(`${context}: debe ser un objeto`);
  return {
    types: parseTypes(value.tipos, `${context}: "tipos"`),
    wrapper: requireNonEmptyString(value.envoltorio, `${context}: "envoltorio"`),
    threshold: requireFraction(value.umbral, `${context}: "umbral"`),
  };
}

export function parseCorpusIndex(raw: string): CorpusIndex {
  const value = parseJson(raw, 'índice del corpus');
  if (!isRecord(value)) throw new ArenaReportError('índice del corpus: la raíz debe ser un objeto');
  if (!isUnknownArray(value.paginas)) {
    throw new ArenaReportError('índice del corpus: "paginas" debe ser una lista');
  }
  return {
    seed: requireSafeInteger(value.semilla, 'índice del corpus: "semilla"'),
    side: requirePositiveInteger(value.lado, 'índice del corpus: "lado"'),
    pages: value.paginas.map((page, position) => parseCorpusPage(page, position)),
  };
}

function isCompareClass(value: unknown): value is CompareClass {
  return typeof value === 'string' && COMPARE_CLASSES.some((pageClass) => pageClass === value);
}

function parseCompareRow(line: string, lineNumber: number): CompareRow {
  const context = `resultado de compare.py (línea ${lineNumber})`;
  const value = parseJson(line, context);
  if (!isRecord(value)) throw new ArenaReportError(`${context}: debe ser un objeto`);
  const page = requireSafeInteger(value.pagina, `${context}: "pagina"`);
  if (page < 0) throw new ArenaReportError(`${context}: "pagina" no puede ser negativa`);
  if (!isCompareClass(value.clase)) {
    throw new ArenaReportError(`${context}: clase desconocida ${JSON.stringify(value.clase)}`);
  }
  const pageClass = value.clase;
  const distinct = value.distintos;
  if (pageClass === 'error') {
    if (distinct !== null) {
      throw new ArenaReportError(`${context}: "distintos" debe ser null cuando la clase es error`);
    }
    return { page, pageClass, distinct: null };
  }
  if (
    typeof distinct !== 'number' ||
    !Number.isFinite(distinct) ||
    distinct < PERCENT_MIN ||
    distinct > PERCENT_MAX
  ) {
    throw new ArenaReportError(`${context}: "distintos" debe ser un porcentaje entre 0 y 100`);
  }
  return { page, pageClass, distinct };
}

export function parseCompareRows(raw: string): readonly CompareRow[] {
  const rows: CompareRow[] = [];
  const lines = raw.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.trim().length === 0) continue;
    rows.push(parseCompareRow(line, index + 1));
  }
  return rows;
}

export function resolvePageResults(
  pageCount: number,
  rows: readonly CompareRow[],
  outcomes: ReadonlyMap<number, RunOutcome>,
): readonly PageResult[] {
  if (!Number.isSafeInteger(pageCount) || pageCount <= 0) {
    throw new ArenaReportError('el número de páginas debe ser un entero positivo');
  }
  const byPage = new Map<number, CompareRow>();
  for (const row of rows) {
    if (row.page < 0 || row.page >= pageCount) {
      throw new ArenaReportError(
        `resultado de la página ${row.page}: no existe en un corpus de ${pageCount} páginas`,
      );
    }
    if (byPage.has(row.page)) {
      throw new ArenaReportError(`resultado de la página ${row.page}: está repetida`);
    }
    byPage.set(row.page, row);
  }
  for (const page of outcomes.keys()) {
    if (page < 0 || page >= pageCount) {
      throw new ArenaReportError(`resultado de la página ${page}: no existe en el corpus`);
    }
  }
  const missing: number[] = [];
  const results: PageResult[] = [];
  for (let page = FIRST_PAGE; page < pageCount; page += 1) {
    const row = byPage.get(page);
    if (row === undefined) {
      missing.push(page);
      continue;
    }
    const outcome = outcomes.get(page);
    if (outcome !== undefined) {
      results.push({ page, pageClass: outcome, distinct: null });
    } else {
      results.push({ page, pageClass: row.pageClass, distinct: row.distinct });
    }
  }
  if (missing.length > 0) {
    throw new ArenaReportError(`faltan resultados para las páginas ${missing.join(', ')}`);
  }
  return results;
}

export function countClasses(results: readonly PageResult[]): Readonly<Record<PageClass, number>> {
  const counts: Record<PageClass, number> = {
    bien: 0,
    mal: 0,
    blanco: 0,
    error: 0,
    cierre: 0,
    cuelgue: 0,
  };
  for (const result of results) {
    counts[result.pageClass] += 1;
  }
  return counts;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareWorstFirst(left: Tally, right: Tally): number {
  const leftRatio = left.correct / left.total;
  const rightRatio = right.correct / right.total;
  if (leftRatio !== rightRatio) return leftRatio - rightRatio;
  return compareText(left.name, right.name);
}

function tally(
  index: CorpusIndex,
  results: readonly PageResult[],
  groupsOf: (page: CorpusPage) => readonly string[],
): readonly Tally[] {
  const pageCount = index.pages.length;
  const byPage = new Map<number, PageResult>();
  for (const result of results) {
    if (result.page < 0 || result.page >= pageCount) {
      throw new ArenaReportError(`resultado de la página ${result.page}: no existe en el corpus`);
    }
    if (byPage.has(result.page)) {
      throw new ArenaReportError(`resultado de la página ${result.page}: está repetida`);
    }
    byPage.set(result.page, result);
  }
  const tallies = new Map<string, { correct: number; total: number }>();
  for (const [pageNumber, page] of index.pages.entries()) {
    const result = byPage.get(pageNumber);
    if (result === undefined) {
      throw new ArenaReportError(`falta el resultado de la página ${pageNumber}`);
    }
    for (const name of groupsOf(page)) {
      const entry = tallies.get(name) ?? { correct: 0, total: 0 };
      entry.total += 1;
      if (result.pageClass === 'bien') entry.correct += 1;
      tallies.set(name, entry);
    }
  }
  return [...tallies.entries()]
    .map(([name, entry]) => ({ name, correct: entry.correct, total: entry.total }))
    .sort(compareWorstFirst);
}

export function tallyByType(index: CorpusIndex, results: readonly PageResult[]): readonly Tally[] {
  return tally(index, results, (page) => [...new Set(page.types)]);
}

export function tallyByWrapper(
  index: CorpusIndex,
  results: readonly PageResult[],
): readonly Tally[] {
  return tally(index, results, (page) => [page.wrapper]);
}

export function median(values: readonly number[]): number {
  if (values.length === 0) {
    throw new ArenaReportError('no se puede calcular la mediana de una lista vacía');
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) {
    throw new ArenaReportError('no se puede calcular la mediana de una lista vacía');
  }
  if (sorted.length % EVEN_DIVISOR === 1) return upper;
  const lower = sorted[middle - 1];
  if (lower === undefined) {
    throw new ArenaReportError('no se puede calcular la mediana de una lista vacía');
  }
  return (lower + upper) / EVEN_DIVISOR;
}

export function worst(values: readonly number[]): number {
  if (values.length === 0) {
    throw new ArenaReportError('no hay valores para calcular el peor');
  }
  let maximum = values[0] ?? Number.NaN;
  for (const value of values) {
    if (value > maximum) maximum = value;
  }
  return maximum;
}

function displayWidth(text: string): number {
  return Array.from(text.normalize('NFC').replace(COMBINING_MARKS, '')).length;
}

function alignCell(cell: string, width: number, alignment: ColumnAlignment): string {
  const padding = Math.max(0, width - displayWidth(cell));
  const spaces = ' '.repeat(padding);
  return alignment === 'right' ? `${spaces}${cell}` : `${cell}${spaces}`;
}

export function formatTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  alignments: readonly ColumnAlignment[],
): string {
  if (headers.length !== alignments.length) {
    throw new ArenaReportError('la tabla necesita una alineación por columna');
  }
  for (const [rowIndex, row] of rows.entries()) {
    if (row.length !== headers.length) {
      throw new ArenaReportError(
        `la fila ${rowIndex + 1} de la tabla tiene ${row.length} columnas y se esperaban ${headers.length}`,
      );
    }
  }
  const widths = headers.map((header, column) => {
    let width = displayWidth(header);
    for (const row of rows) {
      width = Math.max(width, displayWidth(row[column] ?? ''));
    }
    return width;
  });
  const lines = [headers, ...rows].map((row) =>
    row
      .map((cell, column) => alignCell(cell, widths[column] ?? 0, alignments[column] ?? 'left'))
      .join(COLUMN_SEPARATOR)
      .trimEnd(),
  );
  return lines.join('\n');
}

export function rankMessages(messages: readonly string[], limit: number): readonly MessageCount[] {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new ArenaReportError('el límite de mensajes debe ser un entero no negativo');
  }
  const counts = new Map<string, number>();
  for (const message of messages) {
    counts.set(message, (counts.get(message) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([message, count]) => ({ message, count }))
    .sort((left, right) => right.count - left.count || compareText(left.message, right.message))
    .slice(0, limit);
}

export function extractOutputMessages(stdout: string, stderr: string): readonly string[] {
  const messages: string[] = [];
  for (const line of stdout.split('\n')) {
    if (line.trim().length === 0) continue;
    const parsed = parseMaybeJson(line);
    if (!isRecord(parsed)) continue;
    const error = parsed.error;
    if (typeof error === 'string' && error.trim().length > 0) messages.push(error);
  }
  for (const rawLine of stderr.split('\n')) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const detail = STDERR_PROBLEM.exec(line)?.[1];
    if (detail !== undefined && detail.trim().length > 0) {
      messages.push(detail.trim());
    } else {
      messages.push(line);
    }
  }
  return messages;
}

export function parseProtocolTimings(stdout: string): ProtocolTimings {
  let openSeconds: number | undefined;
  let pageSeconds: number | undefined;
  for (const line of stdout.split('\n')) {
    if (line.trim().length === 0) continue;
    const parsed = parseMaybeJson(line);
    if (!isRecord(parsed)) continue;
    const seconds = parsed.s;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds)) continue;
    if (parsed.paso === 'abrir') openSeconds = seconds;
    if (parsed.paso === 'pagina') pageSeconds = seconds;
  }
  return { openSeconds, pageSeconds };
}

export function spreadPageIndexes(pageCount: number, count: number): readonly number[] {
  if (!Number.isSafeInteger(pageCount) || pageCount <= 0) {
    throw new ArenaReportError('el número de páginas debe ser un entero positivo');
  }
  if (!Number.isSafeInteger(count) || count <= 0) {
    throw new ArenaReportError('el número de muestras debe ser un entero positivo');
  }
  if (count > pageCount) {
    throw new ArenaReportError(
      `no se pueden repartir ${count} muestras entre ${pageCount} páginas`,
    );
  }
  if (count === 1) return [FIRST_PAGE];
  const indexes: number[] = [];
  for (let index = 0; index < count; index += 1) {
    indexes.push(Math.round((index * (pageCount - 1)) / (count - 1)));
  }
  if (new Set(indexes).size !== count) {
    throw new ArenaReportError(
      `no se pueden repartir ${count} muestras entre ${pageCount} páginas`,
    );
  }
  return indexes;
}
