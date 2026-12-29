import { isWhitespace, Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import type { PdfDictionary, PdfObject, PdfReference, PdfStream } from './objects.ts';
import { PdfError, PdfUnrecoverableError } from './pdf-error.ts';
import { locateStreamData, type StreamData } from './stream-data.ts';
import { MAX_OBJECT_NUMBER } from './xref-section.ts';

const PERCENT = 0x25;
const SLASH = 0x2f;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const LOWER_O = 0x6f;
const LOWER_T = 0x74;
const DIGIT_ZERO = 0x30;
const DIGIT_NINE = 0x39;
const OBJECT_KEYWORD = 'obj';
const TRAILER_KEYWORD = 'trailer';

export const MAX_INDIRECT_NUMBER_CANDIDATES = 16_384;
const MAX_FAILED_READ_BYTES = 128 * 1024 * 1024;
export const MAX_INDIRECT_NUMBER_CANDIDATES_PER_KEY = 256;

export type ScanCandidate =
  | {
      kind: 'object';
      start: number;
      headerStart: number;
      keywordEnd: number;
      objectNumber: number;
      generation: number;
    }
  | { kind: 'trailer'; start: number; keywordEnd: number };

export type ParsedIndirectObject = {
  objectNumber: number;
  generation: number;
  value: PdfObject;
  end: number;
};

export type FailedReads = { remainingBytes: number };

export type IndirectNumberCandidate = {
  offset: number;
  value: number;
};

type ObjectHeader = {
  headerStart: number;
  objectNumber: number;
  generation: number;
};

export function findNextCandidate(bytes: Uint8Array, from: number): ScanCandidate | undefined {
  let index = from;
  while (index < bytes.length) {
    const byte = bytes[index];
    if (byte === PERCENT) {
      index = skipComment(bytes, index);
      continue;
    }
    if (byte === LOWER_O && matchesKeyword(bytes, index, OBJECT_KEYWORD)) {
      const header = readObjectHeader(bytes, index);
      if (header !== undefined) {
        return {
          kind: 'object',
          start: header.headerStart,
          headerStart: header.headerStart,
          keywordEnd: index + OBJECT_KEYWORD.length,
          objectNumber: header.objectNumber,
          generation: header.generation,
        };
      }
    }
    if (byte === LOWER_T && matchesKeyword(bytes, index, TRAILER_KEYWORD)) {
      return {
        kind: 'trailer',
        start: index,
        keywordEnd: index + TRAILER_KEYWORD.length,
      };
    }
    index += 1;
  }
  return undefined;
}

function skipComment(bytes: Uint8Array, start: number): number {
  let index = start + 1;
  while (index < bytes.length) {
    const byte = bytes[index];
    if (byte === LINE_FEED || byte === CARRIAGE_RETURN) return index;
    index += 1;
  }
  return index;
}

function matchesKeyword(bytes: Uint8Array, start: number, keyword: string): boolean {
  if (start > 0 && !isPdfBoundary(bytes[start - 1])) return false;
  for (let offset = 0; offset < keyword.length; offset += 1) {
    if (bytes[start + offset] !== keyword.charCodeAt(offset)) return false;
  }
  return isPdfBoundary(bytes[start + keyword.length]);
}

export function isPdfBoundary(byte: number | undefined): boolean {
  if (byte === undefined || isWhitespace(byte)) return true;
  switch (byte) {
    case 0x25:
    case 0x28:
    case 0x29:
    case 0x2f:
    case 0x3c:
    case 0x3e:
    case 0x5b:
    case 0x5d:
    case 0x7b:
    case 0x7d:
      return true;
    default:
      return false;
  }
}

function readObjectHeader(bytes: Uint8Array, keywordStart: number): ObjectHeader | undefined {
  const position = skipWhitespaceBackwards(bytes, keywordStart);
  const generationStart = scanDigitsBackwards(bytes, position);
  if (generationStart === undefined) return undefined;
  const generation = parseDecimal(bytes, generationStart, position);
  if (generation === undefined) return undefined;
  const beforeGeneration = skipWhitespaceBackwards(bytes, generationStart);
  if (beforeGeneration === generationStart) return undefined;
  const numberStart = scanDigitsBackwards(bytes, beforeGeneration);
  if (numberStart === undefined || numberStart === beforeGeneration) return undefined;
  const objectNumber = parseDecimal(bytes, numberStart, beforeGeneration);
  if (objectNumber === undefined || objectNumber < 1 || objectNumber > MAX_OBJECT_NUMBER) {
    return undefined;
  }
  if (numberStart > 0 && !isPdfBoundary(bytes[numberStart - 1])) return undefined;
  return { headerStart: numberStart, objectNumber, generation };
}

function skipWhitespaceBackwards(bytes: Uint8Array, start: number): number {
  let position = start;
  while (position > 0 && isWhitespace(bytes[position - 1] ?? -1)) position -= 1;
  return position;
}

function scanDigitsBackwards(bytes: Uint8Array, end: number): number | undefined {
  let start = end;
  while (start > 0) {
    const byte = bytes[start - 1];
    if (byte === undefined || byte < DIGIT_ZERO || byte > DIGIT_NINE) break;
    start -= 1;
  }
  return start === end ? undefined : start;
}

function parseDecimal(bytes: Uint8Array, start: number, end: number): number | undefined {
  let value = 0;
  for (let index = start; index < end; index += 1) {
    const byte = bytes[index];
    if (byte === undefined) return undefined;
    value = value * 10 + (byte - DIGIT_ZERO);
    if (!Number.isSafeInteger(value)) return undefined;
  }
  return value;
}

export function createFailedReads(bytes: Uint8Array): FailedReads {
  return { remainingBytes: MAX_FAILED_READ_BYTES + bytes.length };
}

export function parseIndirect(
  bytes: Uint8Array,
  offset: number,
  failures?: FailedReads,
): ParsedIndirectObject | undefined {
  const lexer = new Lexer(bytes, offset);
  try {
    const parsed = new ObjectParser(lexer).parseIndirectObject('at-offset');
    return {
      objectNumber: parsed.objectNumber,
      generation: parsed.generation,
      value: parsed.value,
      end: lexer.position,
    };
  } catch (error) {
    if (error instanceof PdfUnrecoverableError) throw error;
    if (!(error instanceof PdfError)) throw error;
    if (failures !== undefined) spendFailedRead(failures, lexer.position - offset);
    return undefined;
  }
}

function spendFailedRead(failures: FailedReads, bytes: number): void {
  failures.remainingBytes -= bytes;
  if (failures.remainingBytes < 0) {
    throw new PdfUnrecoverableError('Demasiados objetos dañados al reconstruir la xref');
  }
}

export function dictionaryType(dictionary: PdfDictionary): string | undefined {
  const type = dictionary.entries.get('Type');
  if (type === undefined || typeof type !== 'object' || type === null) return undefined;
  if (type.kind !== 'name') return undefined;
  return type.value;
}

export function asReference(value: PdfObject | undefined): PdfReference | undefined {
  if (value === undefined || typeof value !== 'object' || value === null) return undefined;
  if (value.kind !== 'reference') return undefined;
  return value;
}

export function isDictionary(value: PdfObject): value is PdfDictionary {
  return typeof value === 'object' && value !== null && value.kind === 'dictionary';
}

export function isStream(value: PdfObject): value is PdfStream {
  return typeof value === 'object' && value !== null && value.kind === 'stream';
}

export function isCatalog(value: PdfObject): value is PdfDictionary {
  return isDictionary(value) && dictionaryType(value) === 'Catalog';
}

export function containsStreamHeader(
  bytes: Uint8Array,
  start: number,
  end: number,
  failures: FailedReads,
): boolean {
  let position = start;
  while (position < end) {
    const candidate = findNextCandidate(bytes, position);
    if (candidate === undefined || candidate.start >= end) break;
    if (candidate.kind === 'object') {
      const parsed = parseIndirect(bytes, candidate.headerStart, failures);
      if (parsed !== undefined && isStream(parsed.value)) return true;
    }
    position = candidate.keywordEnd;
  }
  return false;
}

export function collectIndirectNumberCandidates(
  bytes: Uint8Array,
): Map<string, IndirectNumberCandidate[]> {
  const byKey = new Map<string, IndirectNumberCandidate[]>();
  const failures = createFailedReads(bytes);
  let total = 0;
  let position = 0;
  while (position < bytes.length) {
    const candidate = findNextCandidate(bytes, position);
    if (candidate === undefined) break;
    if (candidate.kind === 'trailer') {
      position = candidate.keywordEnd;
      continue;
    }
    const parsed = parseIndirect(bytes, candidate.headerStart, failures);
    if (parsed === undefined) {
      position = candidate.keywordEnd;
      continue;
    }
    const value = parsed.value;
    if (isStream(value)) {
      const rawLength = value.dictionary.entries.get('Length');
      const directLength = typeof rawLength === 'number' ? rawLength : undefined;
      let located: StreamData;
      try {
        located = locateStreamData(bytes, value, directLength, bytes.length);
      } catch (error) {
        if (error instanceof PdfUnrecoverableError) throw error;
        if (error instanceof PdfError) {
          throw new PdfError(
            'La reconstrucción de la xref es ambigua: no se puede delimitar un stream',
          );
        }
        throw error;
      }
      if (
        !located.exact &&
        containsStreamHeader(bytes, value.dataStart, located.objectEnd, failures)
      ) {
        throw new PdfError(
          'La reconstrucción de la xref es ambigua: hay otro stream antes del cierre',
        );
      }
      position = located.objectEnd;
      continue;
    }
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
      if (total >= MAX_INDIRECT_NUMBER_CANDIDATES) {
        throw new PdfUnrecoverableError(
          'Tope de candidatos numéricos para reconstruir la xref superado',
        );
      }
      const key = `${parsed.objectNumber} ${parsed.generation}`;
      const list = byKey.get(key);
      if (list !== undefined && list.length >= MAX_INDIRECT_NUMBER_CANDIDATES_PER_KEY) {
        throw new PdfUnrecoverableError(
          'Tope de candidatos numéricos duplicados al reconstruir la xref superado',
        );
      }
      const entry = { offset: candidate.headerStart, value };
      if (list === undefined) byKey.set(key, [entry]);
      else list.push(entry);
      total += 1;
    }
    position = parsed.end;
  }
  return byKey;
}

export function containsPdfName(
  bytes: Uint8Array,
  start: number,
  end: number,
  name: string,
): boolean {
  const limit = Math.min(end, bytes.length);
  for (let index = start; index < limit; index += 1) {
    if (bytes[index] !== SLASH) continue;
    if (index + 1 + name.length > limit) continue;
    let matches = true;
    for (let offset = 0; offset < name.length; offset += 1) {
      if (bytes[index + 1 + offset] !== name.charCodeAt(offset)) {
        matches = false;
        break;
      }
    }
    if (matches && isPdfBoundary(bytes[index + 1 + name.length])) return true;
  }
  return false;
}
