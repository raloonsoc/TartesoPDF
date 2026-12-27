import type { CosDocument } from '../cos/document.ts';
import type { PdfArray, PdfObject, PdfStream } from '../cos/objects.ts';
import type { Page } from '../cos/page-tree.ts';
import { PdfError, PdfStreamLimitError } from '../cos/pdf-error.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

const MAX_CONTENT_BYTES = 64 * 1024 * 1024;
const CONTENT_STREAM_WORK = 64;
const STREAM_SEPARATOR = 0x20;
const SEPARATOR_BYTES = Uint8Array.of(STREAM_SEPARATOR);
const EMPTY_BYTES = new Uint8Array(0);

export function readContentBytes(
  document: CosDocument,
  page: Page,
  recorder: ProblemRecorder,
): Uint8Array {
  const contentsEntry = page.dictionary.entries.get('Contents');
  if (contentsEntry === undefined) return EMPTY_BYTES;

  let contents: PdfObject;
  try {
    contents = document.resolve(contentsEntry);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(recorder, `No se pudo leer /Contents: ${error.message}`);
    return EMPTY_BYTES;
  }
  if (contents === null) return EMPTY_BYTES;

  const items = contentStreamItems(contents);
  if (items === undefined) {
    addProblem(recorder, 'El contenido de la página no es un stream ni un array de streams');
    return EMPTY_BYTES;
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
      addProblem(
        recorder,
        `Los content streams de la página superan el tope de ${MAX_CONTENT_BYTES} bytes`,
      );
      break;
    }
    if (bytes === undefined) continue;
    if (separatorBytes > 0) {
      chunks.push(SEPARATOR_BYTES);
      totalBytes += separatorBytes;
    }
    chunks.push(bytes);
    totalBytes += bytes.length;
  }

  if (chunks.length === 0) return EMPTY_BYTES;
  if (chunks.length === 1) return chunks[0] ?? EMPTY_BYTES;
  return concatenateChunks(chunks, totalBytes);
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
  try {
    return document.readStream(resolved, maxBytes, 'salvage');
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
