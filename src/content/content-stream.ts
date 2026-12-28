import { type ContentSource, openContentSource } from '../cos/content-source.ts';
import type { CosDocument } from '../cos/document.ts';
import type { PdfArray, PdfObject, PdfStream } from '../cos/objects.ts';
import type { Page } from '../cos/page-tree.ts';
import { PdfError, PdfStreamLimitError } from '../cos/pdf-error.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

const MAX_CONTENT_BYTES = 64 * 1024 * 1024;
export const MAX_STREAMED_CONTENT_BYTES = 2 ** 32;
const CONTENT_STREAM_WORK = 64;
const STREAM_SEPARATOR = 0x20;
const SEPARATOR_BYTES = Uint8Array.of(STREAM_SEPARATOR);
const EMPTY_BYTES = new Uint8Array(0);

export type PageContent =
  | { readonly kind: 'bytes'; readonly bytes: Uint8Array }
  | { readonly kind: 'chunked'; readonly source: ContentSource };

const EMPTY_CONTENT: PageContent = { kind: 'bytes', bytes: EMPTY_BYTES };

export function readPageContent(
  document: CosDocument,
  page: Page,
  recorder: ProblemRecorder,
): PageContent {
  const contentsEntry = page.dictionary.entries.get('Contents');
  if (contentsEntry === undefined) return EMPTY_CONTENT;

  let contents: PdfObject;
  try {
    contents = document.resolve(contentsEntry);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(recorder, `No se pudo leer /Contents: ${error.message}`);
    return EMPTY_CONTENT;
  }
  if (contents === null) return EMPTY_CONTENT;

  const items = contentStreamItems(contents);
  if (items === undefined) {
    addProblem(recorder, 'El contenido de la página no es un stream ni un array de streams');
    return EMPTY_CONTENT;
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for (const item of items) {
    document.chargeWork(CONTENT_STREAM_WORK);
    const separatorBytes = chunks.length > 0 ? SEPARATOR_BYTES.length : 0;
    const available = Math.max(0, MAX_CONTENT_BYTES - totalBytes - separatorBytes);
    let bytes: Uint8Array | undefined;
    try {
      bytes = readStreamItem(document, item, available, recorder);
    } catch (error) {
      if (!(error instanceof PdfStreamLimitError)) throw error;
      return { kind: 'chunked', source: openChunkedContent(document, items, recorder) };
    }
    if (bytes === undefined) continue;
    if (separatorBytes > 0) {
      chunks.push(SEPARATOR_BYTES);
      totalBytes += separatorBytes;
    }
    chunks.push(bytes);
    totalBytes += bytes.length;
  }

  if (chunks.length <= 1) return { kind: 'bytes', bytes: chunks[0] ?? EMPTY_BYTES };
  return { kind: 'bytes', bytes: concatenateChunks(chunks, totalBytes) };
}

function openChunkedContent(
  document: CosDocument,
  items: readonly PdfObject[],
  recorder: ProblemRecorder,
): ContentSource {
  let next = 0;
  let current: ContentSource | undefined;
  const close = (): void => {
    current?.close();
    current = undefined;
  };
  const openNext = (): boolean => {
    const item = items[next];
    if (item === undefined) return false;
    next += 1;
    document.chargeWork(CONTENT_STREAM_WORK);
    current = openStreamItem(document, item, recorder);
    return true;
  };
  return {
    close,
    read(target) {
      for (;;) {
        if (current === undefined) {
          if (!openNext()) break;
          continue;
        }
        const length = readItem(current, target, recorder);
        if (length === 0) {
          close();
          target[0] = STREAM_SEPARATOR;
          return SEPARATOR_BYTES.length;
        }
        return length;
      }
      return 0;
    },
  };
}

export type StreamedBytes = {
  readonly limit: number;
  remaining: number;
};

export function limitContent(
  source: ContentSource,
  streamed: StreamedBytes,
  recorder: ProblemRecorder,
): ContentSource {
  let ended = false;
  return {
    close: () => source.close(),
    read(target) {
      if (ended) return 0;
      const length = source.read(target.subarray(0, streamed.remaining + 1));
      if (length <= streamed.remaining) {
        streamed.remaining -= length;
        return length;
      }
      ended = true;
      const allowed = streamed.remaining;
      streamed.remaining = 0;
      addProblem(
        recorder,
        `El contenido leído por partes supera el tope de ${streamed.limit} bytes`,
      );
      return allowed;
    },
  };
}

function openStreamItem(
  document: CosDocument,
  item: PdfObject,
  recorder: ProblemRecorder,
): ContentSource | undefined {
  const stream = resolveStreamItem(document, item, recorder);
  if (stream === undefined) return undefined;
  try {
    return openContentSource(document, stream);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(recorder, `Content stream roto: ${error.message}`);
    return undefined;
  }
}

function readItem(source: ContentSource, target: Uint8Array, recorder: ProblemRecorder): number {
  try {
    return source.read(target);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(recorder, `Content stream roto: ${error.message}`);
    return 0;
  }
}

function contentStreamItems(contents: PdfObject): readonly PdfObject[] | undefined {
  if (isStream(contents)) return [contents];
  if (isArray(contents)) return contents.items;
  return undefined;
}

function readStreamItem(
  document: CosDocument,
  item: PdfObject,
  maxBytes: number,
  recorder: ProblemRecorder,
): Uint8Array | undefined {
  const stream = resolveStreamItem(document, item, recorder);
  return stream === undefined ? undefined : readStreamBytes(document, stream, maxBytes, recorder);
}

function resolveStreamItem(
  document: CosDocument,
  item: PdfObject,
  recorder: ProblemRecorder,
): PdfStream | undefined {
  let resolved: PdfObject;
  try {
    resolved = document.resolve(item);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(recorder, `No se pudo resolver un stream de contenido: ${error.message}`);
    return undefined;
  }
  if (!isStream(resolved)) {
    addProblem(recorder, 'Se esperaba un stream en el array de /Contents');
    return undefined;
  }
  return resolved;
}

function readStreamBytes(
  document: CosDocument,
  stream: PdfStream,
  maxBytes: number,
  recorder: ProblemRecorder,
): Uint8Array | undefined {
  try {
    return document.readStream(stream, maxBytes, 'salvage');
  } catch (error) {
    if (!(error instanceof PdfError) || error instanceof PdfStreamLimitError) throw error;
    addProblem(recorder, `Content stream roto: ${error.message}`);
    return undefined;
  }
}

function concatenateChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }
  return combined;
}

function isStream(value: PdfObject): value is PdfStream {
  return value !== null && typeof value === 'object' && value.kind === 'stream';
}

function isArray(value: PdfObject): value is PdfArray {
  return value !== null && typeof value === 'object' && value.kind === 'array';
}
