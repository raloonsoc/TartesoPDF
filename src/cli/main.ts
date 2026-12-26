import { readFileSync, writeSync } from 'node:fs';
import manifest from '../../package.json';
import { DocumentError, openDocument } from '../render/open-document.ts';
import { parseArguments, type RenderRequest, UsageError } from './arguments.ts';
import { type ArenaEvent, serializeEvent } from './protocol.ts';

const ENGINE_NAME = 'TartesoPDF';
const STDOUT = 1;
const STDERR = 2;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;
const MILLISECONDS_PER_SECOND = 1000;
const NOT_IMPLEMENTED = 'dibujar páginas todavía no está implementado';

type OpenOutcome =
  | { readonly kind: 'opened'; readonly seconds: number; readonly pageCount: number }
  | { readonly kind: 'failed'; readonly message: string };

type ReadOutcome =
  | { readonly kind: 'ok'; readonly bytes: Uint8Array }
  | { readonly kind: 'failed'; readonly code: string };

function emit(event: ArenaEvent): void {
  writeSync(STDOUT, serializeEvent(event));
}

function main(args: readonly string[]): number {
  let request: RenderRequest;
  try {
    request = parseArguments(args);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    writeSync(STDERR, `${error.message}\n`);
    return EXIT_USAGE;
  }
  emit({ paso: 'motor', nombre: ENGINE_NAME, version: manifest.version });
  const outcome = openRequest(request);
  if (outcome.kind === 'failed') {
    emit({ paso: 'abrir', error: outcome.message });
    return EXIT_FAILURE;
  }
  emit({ paso: 'abrir', s: outcome.seconds, paginas: outcome.pageCount });
  for (const n of request.pages) emit(pageEvent(n, outcome.pageCount));
  return EXIT_FAILURE;
}

function openRequest(request: RenderRequest): OpenOutcome {
  const start = performance.now();
  const read = readFile(request.file);
  if (read.kind === 'failed') {
    return { kind: 'failed', message: `no se puede leer el fichero (${read.code})` };
  }
  try {
    const document = openDocument(read.bytes);
    return {
      kind: 'opened',
      seconds: (performance.now() - start) / MILLISECONDS_PER_SECOND,
      pageCount: document.pageCount,
    };
  } catch (error) {
    if (error instanceof DocumentError) return { kind: 'failed', message: error.message };
    throw error;
  }
}

function readFile(file: string): ReadOutcome {
  try {
    return { kind: 'ok', bytes: readFileSync(file) };
  } catch (error) {
    if (isSystemError(error)) return { kind: 'failed', code: error.code };
    throw error;
  }
}

function isSystemError(error: unknown): error is Error & { readonly code: string } {
  return error instanceof Error && 'code' in error && typeof error.code === 'string';
}

function pageEvent(n: number, pageCount: number): ArenaEvent {
  if (n > pageCount) {
    return {
      paso: 'pagina',
      n,
      error: `la página ${n} no existe; el documento tiene ${pageCount}`,
    };
  }
  return { paso: 'pagina', n, error: NOT_IMPLEMENTED };
}

process.exitCode = main(Bun.argv.slice(2));
