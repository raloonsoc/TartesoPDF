import type { FileBytes } from './file-bytes.ts';
import { isWhitespace, Lexer } from './lexer.ts';
import type { PdfObject, PdfStream } from './objects.ts';
import { PdfError } from './pdf-error.ts';

export const MAX_DECODED_STREAM_BYTES = 256 * 1024 * 1024;

const ENDSTREAM = 'endstream';
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const PERCENT = 0x25;
const STREAM_END_BYTES = 4096;
const MAX_GAP_BYTES = 64 * 1024;

export type StreamData = {
  readonly data: Uint8Array;
  readonly objectEnd: number;
  readonly exact: boolean;
};

export function readStreamData(
  file: FileBytes,
  stream: PdfStream,
  length: PdfObject | undefined,
  limit = file.length,
): Uint8Array {
  const { dataStart } = stream;
  const declaredEnd = dataStart + (validLength(length, file.length - dataStart) ?? 0);
  if (declaredEnd <= limit) {
    const end = declaredEnd + STREAM_END_BYTES;
    const near = file.upTo(dataStart, end);
    const exact = locateExactStreamData(near, stream, length, limit);
    if (exact !== undefined && (exact.objectEnd < near.length || near.length === file.length)) {
      return exact.data;
    }
  }
  const searched = file.upTo(dataStart, Math.max(limit, dataStart) + MAX_GAP_BYTES);
  if (declaredEnd <= limit) return locateStreamData(searched, stream, length, limit).data;
  const reachable = file.upTo(declaredEnd, declaredEnd + MAX_GAP_BYTES);
  return locateStreamData(reachable, stream, length, limit).data;
}

export function locateExactStreamData(
  bytes: Uint8Array,
  stream: PdfStream,
  length: PdfObject | undefined,
  limit = bytes.length,
): StreamData | undefined {
  const { dataStart } = stream;
  const searchLimit = Math.min(Math.max(limit, dataStart), bytes.length);
  const declaredLength = validLength(length, bytes.length - dataStart);
  if (declaredLength === undefined) return undefined;
  const end = dataStart + declaredLength;
  const objectEnd = verifyStreamEnd(bytes, end);
  if (objectEnd === undefined || objectEnd > searchLimit) return undefined;
  return { data: bytes.subarray(dataStart, end), objectEnd, exact: true };
}

export function locateStreamData(
  bytes: Uint8Array,
  stream: PdfStream,
  length: PdfObject | undefined,
  limit = bytes.length,
): StreamData {
  const { dataStart } = stream;
  const searchLimit = Math.min(Math.max(limit, dataStart), bytes.length);
  const exact = locateExactStreamData(bytes, stream, length, searchLimit);
  if (exact !== undefined) return exact;

  const located = findVerifiedEnd(bytes, dataStart, searchLimit);
  if (located !== undefined) {
    return {
      data: bytes.subarray(dataStart, located.dataEnd),
      objectEnd: located.objectEnd,
      exact: false,
    };
  }
  const declaredLength = validLength(length, bytes.length - dataStart);
  if (declaredLength === undefined) {
    throw new PdfError('Longitud de stream inválida', dataStart);
  }
  const end = dataStart + declaredLength;
  if (verifyStreamEnd(bytes, end) !== undefined) {
    throw new PdfError('El stream sobrepasa el límite de búsqueda', end);
  }
  const lexer = new Lexer(bytes, skipWhitespace(bytes, end));
  if (!lexer.consumeKeywordAtPosition(ENDSTREAM)) {
    throw new PdfError('Se esperaba endstream tras los bytes declarados en /Length', end);
  }
  throw new PdfError('Se esperaba endobj después de endstream', lexer.position);
}

function validLength(length: PdfObject | undefined, available: number): number | undefined {
  if (
    typeof length !== 'number' ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > available
  ) {
    return undefined;
  }
  return length;
}

type Gap = { from: number; to: number };

function skipGap(bytes: Uint8Array, start: number, gap: Gap): number {
  let position = start;
  let inComment = false;
  while (position < bytes.length) {
    const byte = bytes[position] ?? -1;
    const endsLine = byte === LINE_FEED || byte === CARRIAGE_RETURN;
    if ((endsLine || byte === PERCENT) && position >= gap.from && position < gap.to) {
      return gap.to;
    }
    if (endsLine) inComment = false;
    else if (byte === PERCENT) inComment = true;
    else if (!inComment && !isWhitespace(byte)) break;
    position += 1;
  }
  gap.from = start;
  gap.to = position;
  return position;
}

function verifyStreamEnd(
  bytes: Uint8Array,
  dataEnd: number,
  gap: Gap = { from: 0, to: 0 },
): number | undefined {
  if (dataEnd < 0 || dataEnd > bytes.length) return undefined;
  const marker = skipWhitespace(bytes, dataEnd);
  const lexer = new Lexer(bytes, marker);
  if (!lexer.consumeKeywordAtPosition(ENDSTREAM)) return undefined;
  lexer.position = skipGap(bytes, lexer.position, gap);
  if (!lexer.consumeKeywordAtPosition('endobj')) return undefined;
  return lexer.position;
}

function findVerifiedEnd(
  bytes: Uint8Array,
  dataStart: number,
  limit: number,
): { dataEnd: number; objectEnd: number } | undefined {
  const lastStart = limit - ENDSTREAM.length;
  const gap: Gap = { from: 0, to: 0 };
  for (let marker = dataStart; marker <= lastStart; marker += 1) {
    if (bytes[marker] !== ENDSTREAM.charCodeAt(0)) continue;
    if (!matchesEndstream(bytes, marker)) continue;
    if (marker > dataStart && !isWhitespace(bytes[marker - 1] ?? -1)) continue;
    const dataEnd = trimLineEnding(bytes, dataStart, marker);
    const objectEnd = verifyStreamEnd(bytes, dataEnd, gap);
    if (objectEnd !== undefined && objectEnd <= limit) return { dataEnd, objectEnd };
  }
  return undefined;
}

function matchesEndstream(bytes: Uint8Array, start: number): boolean {
  for (let offset = 0; offset < ENDSTREAM.length; offset += 1) {
    if (bytes[start + offset] !== ENDSTREAM.charCodeAt(offset)) return false;
  }
  return true;
}

function trimLineEnding(bytes: Uint8Array, dataStart: number, end: number): number {
  if (end <= dataStart) return end;
  if (bytes[end - 1] === LINE_FEED) {
    const withoutLineFeed = end - 1;
    if (withoutLineFeed > dataStart && bytes[withoutLineFeed - 1] === CARRIAGE_RETURN) {
      return withoutLineFeed - 1;
    }
    return withoutLineFeed;
  }
  if (bytes[end - 1] === CARRIAGE_RETURN) return end - 1;
  return end;
}

function skipWhitespace(bytes: Uint8Array, start: number): number {
  let position = start;
  while (position < bytes.length && isWhitespace(bytes[position] ?? -1)) position += 1;
  return position;
}
