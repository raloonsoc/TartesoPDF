import { writeSync } from 'node:fs';
import manifest from '../../package.json';
import {
  DocumentError,
  type OpenedDocument,
  openDocument,
  PageError,
} from '../render/open-document.ts';
import { type DocumentFile, readDocumentFile } from './document-file.ts';
import type { RenderPageResult } from '../render/render-page.ts';
import { parseArguments, type RenderRequest, UsageError } from './arguments.ts';
import { pageDeadline } from './page-deadline.ts';
import { writePpm } from './ppm.ts';
import { type ArenaEvent, serializeEvent } from './protocol.ts';

const ENGINE_NAME = 'TartesoPDF';
const STDOUT = 1;
const STDERR = 2;
const EXIT_SUCCESS = 0;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;
const MILLISECONDS_PER_SECOND = 1000;

type OpenOutcome =
  | {
      readonly kind: 'opened';
      readonly seconds: number;
      readonly document: OpenedDocument;
    }
  | { readonly kind: 'failed'; readonly message: string };

type ReadOutcome =
  | { readonly kind: 'ok'; readonly content: DocumentFile }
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
  const document = outcome.document;
  emit({ paso: 'abrir', s: outcome.seconds, paginas: document.pageCount });
  let failed = false;
  for (const n of request.pages) {
    if (!renderRequestedPage(document, request, n)) failed = true;
  }
  return failed ? EXIT_FAILURE : EXIT_SUCCESS;
}

function renderRequestedPage(document: OpenedDocument, request: RenderRequest, n: number): boolean {
  if (n > document.pageCount) {
    emit({
      paso: 'pagina',
      n,
      error: `la página ${n} no existe; el documento tiene ${document.pageCount}`,
    });
    return false;
  }
  const start = performance.now();
  let rendered: RenderPageResult;
  try {
    rendered = document.renderPage(n - 1, request.longSidePixels, pageDeadline(start));
  } catch (error) {
    if (error instanceof PageError) {
      emit({ paso: 'pagina', n, error: error.message });
      return false;
    }
    throw error;
  }
  const seconds = (performance.now() - start) / MILLISECONDS_PER_SECOND;
  if (rendered.completion.kind === 'partial') {
    writeSync(
      STDERR,
      `página ${n}: dibujada en parte; presupuesto agotado: ${rendered.completion.exhausted}\n`,
    );
  }
  if (rendered.problemCount > 0) {
    writeSync(
      STDERR,
      `página ${n}: ${rendered.problemCount} problemas; el primero: ${rendered.problems[0] ?? ''}\n`,
    );
  }
  try {
    writePpm(request.outputPrefix, n, rendered.surface);
  } catch (error) {
    if (isSystemError(error)) {
      emit({
        paso: 'pagina',
        n,
        error: `no se puede escribir el PPM (${error.code})`,
      });
      return false;
    }
    throw error;
  }
  emit({
    paso: 'pagina',
    n,
    s: seconds,
    pt: [rendered.widthPoints, rendered.heightPoints],
    px: [rendered.surface.width, rendered.surface.height],
  });
  return true;
}

function openRequest(request: RenderRequest): OpenOutcome {
  const start = performance.now();
  const read = readFile(request.file);
  if (read.kind === 'failed') {
    return { kind: 'failed', message: `no se puede leer el fichero (${read.code})` };
  }
  try {
    const document = openDocument(read.content);
    return {
      kind: 'opened',
      seconds: (performance.now() - start) / MILLISECONDS_PER_SECOND,
      document,
    };
  } catch (error) {
    if (error instanceof DocumentError) return { kind: 'failed', message: error.message };
    throw error;
  }
}

function readFile(file: string): ReadOutcome {
  try {
    return { kind: 'ok', content: readDocumentFile(file) };
  } catch (error) {
    if (isSystemError(error)) return { kind: 'failed', code: error.code };
    throw error;
  }
}

function isSystemError(error: unknown): error is Error & { readonly code: string } {
  return error instanceof Error && 'code' in error && typeof error.code === 'string';
}

process.exitCode = main(Bun.argv.slice(2));
