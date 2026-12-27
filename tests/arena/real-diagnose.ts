import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PageClass } from './report.ts';
import { defineRecordEntry, parseScore, type ScoreEntry } from './real-causes.ts';

const USAGE =
  'uso: bun tests/arena/real-diagnose.ts --pdfs DIRECTORIO --score FICHERO --out FICHERO [--source DIRECTORIO]';
const PAGE_SIDE = 800;
const MAX_PROBLEMS = 12;
const DEFAULT_SOURCE = resolve(import.meta.dir, '../..');

class RealDiagnoseError extends Error {
  override readonly name = 'RealDiagnoseError';
}

type Options = {
  readonly source: string;
  readonly pdfs: string;
  readonly score: string;
  readonly out: string;
};

type RenderResult = {
  readonly problemCount: number;
  readonly problems: readonly string[];
};

export type OpenedDocument = {
  renderPage(index: number, longSidePixels: number): RenderResult;
};

export type DocumentModule = {
  readonly openDocument: (bytes: Uint8Array) => OpenedDocument;
};

export type DiagnosticEntry = readonly [PageClass, number, readonly string[]];

const OPTION_NAMES = ['--source', '--pdfs', '--score', '--out'] as const;
type OptionName = (typeof OPTION_NAMES)[number];

function isOptionName(value: string): value is OptionName {
  return OPTION_NAMES.some((name) => name === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOpenedDocument(value: unknown): value is OpenedDocument {
  return isRecord(value) && typeof value.renderPage === 'function';
}

function isRenderResult(value: unknown): value is RenderResult {
  return (
    isRecord(value) &&
    typeof value.problemCount === 'number' &&
    Array.isArray(value.problems) &&
    value.problems.every((problem) => typeof problem === 'string')
  );
}

function isDocumentModule(value: unknown): value is DocumentModule {
  return isRecord(value) && typeof value.openDocument === 'function';
}

function parseOptions(args: readonly string[]): Options {
  const values = new Map<OptionName, string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (flag === undefined || value === undefined || !isOptionName(flag)) {
      throw new RealDiagnoseError(USAGE);
    }
    if (values.has(flag)) {
      throw new RealDiagnoseError(`opción repetida: ${flag}`);
    }
    values.set(flag, value);
  }
  const pdfs = values.get('--pdfs');
  const score = values.get('--score');
  const out = values.get('--out');
  if (pdfs === undefined || score === undefined || out === undefined) {
    throw new RealDiagnoseError(USAGE);
  }
  return { source: values.get('--source') ?? DEFAULT_SOURCE, pdfs, score, out };
}

async function loadDocumentModule(source: string): Promise<DocumentModule> {
  const modulePath = join(source, 'src', 'render', 'open-document.ts');
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(modulePath).href);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new RealDiagnoseError(`no se pudo cargar ${modulePath}: ${detail}`);
  }
  if (!isDocumentModule(loaded)) {
    throw new RealDiagnoseError(`${modulePath} no exporta openDocument`);
  }
  return loaded;
}

function readScore(path: string): ReturnType<typeof parseScore> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new RealDiagnoseError(`no se pudo leer la puntuación (${path}): ${detail}`);
  }
  return parseScore(parsed);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function outcomeDiagnostic(pageClass: 'cierre' | 'cuelgue'): DiagnosticEntry {
  return [pageClass, 1, [`La medición terminó en ${pageClass}; no se vuelve a dibujar`]];
}

export function diagnoseScore(
  score: readonly ScoreEntry[],
  pdfs: string,
  module: DocumentModule,
): Record<string, DiagnosticEntry> {
  const results: Record<string, DiagnosticEntry> = {};
  for (const entry of score) {
    if (entry.pageClass === 'bien') continue;
    if (entry.pageClass === 'cierre' || entry.pageClass === 'cuelgue') {
      defineRecordEntry(results, entry.name, outcomeDiagnostic(entry.pageClass));
      continue;
    }
    const pdfPath = join(pdfs, `${entry.name}.pdf`);
    try {
      const opened: unknown = module.openDocument(readFileSync(pdfPath));
      if (!isOpenedDocument(opened)) {
        throw new RealDiagnoseError(`openDocument no devolvió un documento para ${entry.name}`);
      }
      const rendered: unknown = opened.renderPage(0, PAGE_SIDE);
      if (!isRenderResult(rendered)) {
        throw new RealDiagnoseError(`renderPage no devolvió problemas para ${entry.name}`);
      }
      defineRecordEntry(results, entry.name, [
        entry.pageClass,
        rendered.problemCount,
        [...new Set(rendered.problems)].slice(0, MAX_PROBLEMS),
      ]);
    } catch (error) {
      defineRecordEntry(results, entry.name, [entry.pageClass, 1, [errorMessage(error)]]);
    }
  }
  return results;
}

async function main(): Promise<number> {
  const options = parseOptions(process.argv.slice(2));
  const module = await loadDocumentModule(options.source);
  const score = readScore(options.score);
  const results = diagnoseScore(score, options.pdfs, module);
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, JSON.stringify(results));
  process.stdout.write(`Páginas diagnosticadas: ${Object.keys(results).length}\n`);
  return 0;
}

if (import.meta.main) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      if (!(error instanceof RealDiagnoseError)) throw error;
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    },
  );
}
