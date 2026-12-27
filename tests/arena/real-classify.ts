import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  classifyResults,
  parseAnnotations,
  parseDiagnostics,
  parseScore,
  RealCausesError,
} from './real-causes.ts';
import { formatTable } from './table.ts';

const USAGE =
  'uso: bun tests/arena/real-classify.ts --score FICHERO --diagnostics FICHERO --annotations FICHERO --out FICHERO';
const PERCENT_FACTOR = 100;
const PERCENT_DECIMALS = 1;
const DASH = '—';

class RealClassifyError extends Error {
  override readonly name = 'RealClassifyError';
}

type Options = {
  readonly score: string;
  readonly diagnostics: string;
  readonly annotations: string;
  readonly out: string;
};

const OPTION_NAMES = ['--score', '--diagnostics', '--annotations', '--out'] as const;
type OptionName = (typeof OPTION_NAMES)[number];

function isOptionName(value: string): value is OptionName {
  return OPTION_NAMES.some((name) => name === value);
}

function parseOptions(args: readonly string[]): Options {
  const values = new Map<OptionName, string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (flag === undefined || value === undefined || !isOptionName(flag)) {
      throw new RealClassifyError(USAGE);
    }
    if (values.has(flag)) {
      throw new RealClassifyError(`opción repetida: ${flag}`);
    }
    values.set(flag, value);
  }
  const score = values.get('--score');
  const diagnostics = values.get('--diagnostics');
  const annotations = values.get('--annotations');
  const out = values.get('--out');
  if (
    score === undefined ||
    diagnostics === undefined ||
    annotations === undefined ||
    out === undefined
  ) {
    throw new RealClassifyError(USAGE);
  }
  return { score, diagnostics, annotations, out };
}

function readJson(path: string, label: string): unknown {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return parsed;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new RealClassifyError(`no se pudo leer ${label} (${path}): ${detail}`);
  }
}

function percentText(pages: number, total: number): string {
  if (total === 0) return DASH;
  return `${((PERCENT_FACTOR * pages) / total).toFixed(PERCENT_DECIMALS)} %`;
}

function main(): number {
  const options = parseOptions(process.argv.slice(2));
  const score = parseScore(readJson(options.score, 'las puntuaciones'));
  const diagnostics = parseDiagnostics(readJson(options.diagnostics, 'los diagnósticos'));
  const annotations = parseAnnotations(readJson(options.annotations, 'las anotaciones'));
  const report = classifyResults(score, diagnostics, annotations);
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(report)}\n`);
  const table = formatTable(
    ['Causa probable', 'Páginas', '% de fallos'],
    report.causes.map((cause) => [
      cause.label,
      String(cause.pages),
      percentText(cause.pages, report.failed),
    ]),
    ['left', 'right', 'right'],
  );
  const lines = [
    'Clasificación de fallos de PDFs reales',
    `Páginas medidas: ${report.judged}`,
    `Fallos clasificados: ${report.failed}`,
    '',
    table,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  if (!(error instanceof RealClassifyError) && !(error instanceof RealCausesError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
