import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import {
  asReference,
  collectIndirectNumberCandidates,
  containsPdfName,
  containsStreamHeader,
  dictionaryType,
  findNextCandidate,
  type IndirectNumberCandidate,
  isCatalog,
  isDictionary,
  isStream,
  parseIndirect,
  type ScanCandidate,
} from './object-scan.ts';
import { type ObjectStream, readCompressedObject, readObjectStream } from './object-stream.ts';
import type { PdfDictionary, PdfObject, PdfReference, PdfStream } from './objects.ts';
import { PdfError, PdfUnrecoverableError } from './pdf-error.ts';
import {
  locateExactStreamData,
  locateStreamData,
  MAX_DECODED_STREAM_BYTES,
  type StreamData,
} from './stream-data.ts';
import { decodeStream } from './stream-decoder.ts';
import { MAX_OBJECT_NUMBER, type XrefEntry } from './xref-section.ts';

const MAX_REBUILT_OBJECTS = 1_000_000;
const MAX_FAILED_CANDIDATES = 1024;
const MAX_TRAILER_BYTES = 64 * 1024;
const MAX_FAILED_TRAILER_BYTES = 8 * 1024 * 1024;
const MAX_REBUILT_OBJECT_STREAM_BYTES = 512 * 1024 * 1024;

type CatalogCandidate = {
  generation: number;
  order: number;
};

type NumericValue = {
  generation: number;
  value: number;
};

type RebuiltXref = {
  entries: Map<number, XrefEntry>;
  trailer: PdfDictionary;
};

type ScanState = {
  readonly entries: Map<number, XrefEntry>;
  readonly catalogs: Map<number, CatalogCandidate>;
  readonly numericValues: Map<number, NumericValue>;
  indirectNumbers: ReadonlyMap<string, readonly IndirectNumberCandidate[]> | undefined;
  trailerRoot: PdfReference | undefined;
  definitionOrder: number;
  scannedObjects: number;
  failedCandidates: number;
  failedTrailerBytes: number;
  remainingObjectStreamBytes: number;
  checkDeadline: () => void;
};

export function rebuildXref(
  bytes: Uint8Array,
  checkDeadline: () => void = () => {},
): RebuiltXref | undefined {
  const state: ScanState = {
    entries: new Map(),
    catalogs: new Map(),
    numericValues: new Map(),
    indirectNumbers: undefined,
    trailerRoot: undefined,
    definitionOrder: 0,
    scannedObjects: 0,
    failedCandidates: 0,
    failedTrailerBytes: bytes.length + MAX_FAILED_TRAILER_BYTES,
    remainingObjectStreamBytes: MAX_REBUILT_OBJECT_STREAM_BYTES,
    checkDeadline,
  };
  let position = 0;

  while (position < bytes.length) {
    checkDeadline();
    const candidate = findNextCandidate(bytes, position);
    if (candidate === undefined) break;
    if (candidate.kind === 'trailer') {
      position = scanTrailer(bytes, candidate, state);
      continue;
    }
    const parsed = parseIndirect(bytes, candidate.headerStart);
    if (parsed === undefined) {
      rejectEncryptedAfterObject(bytes, candidate);
      registerFailedCandidate(state);
      position = candidate.keywordEnd;
      continue;
    }
    if (
      parsed.objectNumber !== candidate.objectNumber ||
      parsed.generation !== candidate.generation ||
      parsed.objectNumber < 1 ||
      parsed.objectNumber > MAX_OBJECT_NUMBER ||
      !Number.isSafeInteger(parsed.generation) ||
      parsed.generation < 0
    ) {
      registerFailedCandidate(state);
      position = candidate.keywordEnd;
      continue;
    }
    state.scannedObjects += 1;
    if (state.scannedObjects > MAX_REBUILT_OBJECTS) {
      throw new PdfUnrecoverableError('Tope de objetos reconstruidos superado');
    }
    inspectObject(parsed.value, state);
    recordDefinition(parsed.objectNumber, parsed.generation, parsed.value, state);
    state.entries.set(parsed.objectNumber, {
      kind: 'offset',
      offset: candidate.headerStart,
      generation: parsed.generation,
    });

    const value = parsed.value;
    if (!isStream(value)) {
      position = parsed.end;
      continue;
    }
    const length = resolveStreamLength(bytes, value, state);
    let located: StreamData;
    try {
      located = locateStreamData(bytes, value, length, bytes.length);
    } catch (error) {
      if (error instanceof PdfUnrecoverableError) throw error;
      if (error instanceof PdfError) return undefined;
      throw error;
    }
    if (!located.exact && containsStreamHeader(bytes, value.dataStart, located.objectEnd)) {
      throw new PdfError(
        'La reconstrucción de la xref es ambigua: hay otro stream antes del cierre',
      );
    }
    position = located.objectEnd;
    if (parsed.generation === 0 && dictionaryType(value.dictionary) === 'ObjStm') {
      scanObjectStream(value.dictionary, located.data, parsed.objectNumber, state);
    }
  }

  const root = recoveredCatalog(state);
  if (root === undefined) return undefined;
  let highest = 0;
  for (const number of state.entries.keys()) {
    if (number > highest) highest = number;
  }
  const trailerEntries = new Map<string, PdfObject>([
    ['Size', highest + 1],
    ['Root', { kind: 'reference', objectNumber: root.objectNumber, generation: root.generation }],
  ]);
  return {
    entries: state.entries,
    trailer: { kind: 'dictionary', entries: trailerEntries },
  };
}

function registerFailedCandidate(state: ScanState): void {
  state.failedCandidates += 1;
  if (state.failedCandidates > MAX_FAILED_CANDIDATES) {
    throw new PdfUnrecoverableError('Tope de candidatos fallidos al reconstruir la xref superado');
  }
}

function recordDefinition(
  objectNumber: number,
  generation: number,
  value: PdfObject,
  state: ScanState,
): void {
  const order = state.definitionOrder;
  state.definitionOrder += 1;
  if (isCatalog(value)) state.catalogs.set(objectNumber, { generation, order });
  else state.catalogs.delete(objectNumber);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    state.numericValues.set(objectNumber, { generation, value });
  } else {
    state.numericValues.delete(objectNumber);
  }
}

function resolveStreamLength(
  bytes: Uint8Array,
  stream: PdfStream,
  state: ScanState,
): number | undefined {
  const rawLength = stream.dictionary.entries.get('Length');
  if (typeof rawLength === 'number') return rawLength;
  const reference = asReference(rawLength);
  if (reference === undefined) return undefined;
  return resolveIndirectLength(bytes, stream, reference, state);
}

function resolveIndirectLength(
  bytes: Uint8Array,
  stream: PdfStream,
  reference: PdfReference,
  state: ScanState,
): number {
  const known = state.numericValues.get(reference.objectNumber);
  if (
    known !== undefined &&
    known.generation === reference.generation &&
    locateExactStreamData(bytes, stream, known.value, bytes.length) !== undefined
  ) {
    return known.value;
  }
  const key = `${reference.objectNumber} ${reference.generation}`;
  state.indirectNumbers ??= collectIndirectNumberCandidates(bytes);
  const candidates = state.indirectNumbers.get(key) ?? [];
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index];
    if (candidate === undefined) continue;
    const exact = locateExactStreamData(bytes, stream, candidate.value, bytes.length);
    if (exact === undefined) continue;
    if (
      candidate.offset > stream.dataStart &&
      candidate.offset < stream.dataStart + candidate.value
    ) {
      continue;
    }
    if (candidate.offset >= stream.dataStart && candidate.offset < exact.objectEnd) continue;
    return candidate.value;
  }
  throw new PdfError(
    'La reconstrucción de la xref es ambigua: /Length indirecto sin candidato válido',
  );
}

function rejectEncryptedRange(bytes: Uint8Array, start: number, end: number): void {
  if (containsPdfName(bytes, start, end, 'Encrypt')) {
    throw new PdfUnrecoverableError('La reconstrucción no admite documentos cifrados');
  }
}

function rejectEncryptedAfterObject(
  bytes: Uint8Array,
  candidate: Extract<ScanCandidate, { kind: 'object' }>,
): void {
  const next = findNextCandidate(bytes, candidate.keywordEnd);
  rejectEncryptedRange(bytes, candidate.keywordEnd, next?.start ?? bytes.length);
}

function scanTrailer(
  bytes: Uint8Array,
  candidate: Extract<ScanCandidate, { kind: 'trailer' }>,
  state: ScanState,
): number {
  const next = findNextCandidate(bytes, candidate.keywordEnd);
  rejectEncryptedRange(bytes, candidate.keywordEnd, next?.start ?? bytes.length);
  if (state.failedTrailerBytes <= 0) return candidate.keywordEnd;
  const end = Math.min(bytes.length, candidate.keywordEnd + MAX_TRAILER_BYTES);
  try {
    const lexer = new Lexer(bytes.subarray(0, end), candidate.keywordEnd);
    const value = new ObjectParser(lexer).parseObject();
    if (isDictionary(value)) {
      inspectTrailerDictionary(value, state);
      return lexer.position;
    }
  } catch (error) {
    if (error instanceof PdfUnrecoverableError) throw error;
    if (!(error instanceof PdfError)) throw error;
  }
  state.failedTrailerBytes -= end - candidate.keywordEnd;
  return candidate.keywordEnd;
}

function inspectObject(value: PdfObject, state: ScanState): void {
  if (typeof value !== 'object' || value === null) return;
  if (value.kind === 'stream') {
    inspectDictionary(value.dictionary, state);
    return;
  }
  if (value.kind === 'dictionary') inspectDictionary(value, state);
}

function inspectDictionary(dictionary: PdfDictionary, state: ScanState): void {
  if (dictionary.entries.has('Encrypt')) {
    throw new PdfUnrecoverableError('La reconstrucción no admite documentos cifrados');
  }
  if (dictionaryType(dictionary) === 'XRef') captureTrailerRoot(dictionary, state);
}

function inspectTrailerDictionary(dictionary: PdfDictionary, state: ScanState): void {
  if (dictionary.entries.has('Encrypt')) {
    throw new PdfUnrecoverableError('La reconstrucción no admite documentos cifrados');
  }
  captureTrailerRoot(dictionary, state);
}

function captureTrailerRoot(dictionary: PdfDictionary, state: ScanState): void {
  const root = asReference(dictionary.entries.get('Root'));
  if (root !== undefined) state.trailerRoot = root;
}

function scanObjectStream(
  dictionary: PdfDictionary,
  encoded: Uint8Array,
  streamNumber: number,
  state: ScanState,
): void {
  const limit = Math.min(MAX_DECODED_STREAM_BYTES, state.remainingObjectStreamBytes);
  let decoded: Uint8Array;
  try {
    decoded = decodeStream(encoded, dictionary, identity, limit, false, {
      work: state.checkDeadline,
    });
  } catch (error) {
    if (error instanceof PdfUnrecoverableError) throw error;
    if (error instanceof PdfError) return;
    throw error;
  }
  if (decoded.length > state.remainingObjectStreamBytes) {
    throw new PdfUnrecoverableError('Presupuesto de bytes de streams de objetos superado');
  }
  state.remainingObjectStreamBytes -= decoded.length;

  let stream: ObjectStream;
  try {
    stream = readObjectStream(
      decoded,
      dictionary.entries.get('N') ?? null,
      dictionary.entries.get('First') ?? null,
    );
  } catch (error) {
    if (error instanceof PdfUnrecoverableError) throw error;
    if (error instanceof PdfError) return;
    throw error;
  }
  if (state.entries.size + stream.ranges.size > MAX_REBUILT_OBJECTS) {
    throw new PdfUnrecoverableError('Tope de objetos reconstruidos superado');
  }
  let index = 0;
  for (const number of stream.ranges.keys()) {
    state.entries.set(number, { kind: 'compressed', streamNumber, index });
    index += 1;
    let value: PdfObject;
    try {
      value = readCompressedObject(stream, number);
    } catch (error) {
      recordDefinition(number, 0, null, state);
      if (error instanceof PdfUnrecoverableError) throw error;
      if (error instanceof PdfError) continue;
      throw error;
    }
    inspectObject(value, state);
    recordDefinition(number, 0, value, state);
  }
}

function identity(object: PdfObject): PdfObject {
  return object;
}

function recoveredCatalog(
  state: ScanState,
): { objectNumber: number; generation: number } | undefined {
  const root = state.trailerRoot;
  if (root !== undefined) {
    const candidate = state.catalogs.get(root.objectNumber);
    if (candidate !== undefined && candidate.generation === root.generation) {
      return { objectNumber: root.objectNumber, generation: root.generation };
    }
  }
  let best: { objectNumber: number; generation: number; order: number } | undefined;
  for (const [objectNumber, candidate] of state.catalogs) {
    if (best === undefined || candidate.order > best.order) {
      best = { objectNumber, generation: candidate.generation, order: candidate.order };
    }
  }
  if (best === undefined) return undefined;
  return { objectNumber: best.objectNumber, generation: best.generation };
}
