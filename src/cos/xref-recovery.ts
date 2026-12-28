import type { DocumentEncryption, OpenedEncryption } from './encryption.ts';
import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import {
  asReference,
  containsStreamHeader,
  createFailedReads,
  dictionaryType,
  findNextCandidate,
  isCatalog,
  isDictionary,
  isStream,
  parseIndirect,
  type ScanCandidate,
} from './object-scan.ts';
import { type ObjectStream, readCompressedObject, readObjectStream } from './object-stream.ts';
import type { PdfDictionary, PdfObject, PdfReference } from './objects.ts';
import { PdfError, PdfUnrecoverableError } from './pdf-error.ts';
import { recoverEncryption } from './recovery-encryption.ts';
import {
  createRecoveryFindings,
  noteDamagedTrailer,
  noteDamagedXrefStream,
  noteDefinition,
  noteTrailer,
  type RecoveryFindings,
} from './recovery-findings.ts';
import { type LengthLookup, type NumericValue, resolveStreamLength } from './recovery-length.ts';
import { locateStreamData, MAX_DECODED_STREAM_BYTES, type StreamData } from './stream-data.ts';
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

type RebuiltXref = {
  entries: Map<number, XrefEntry>;
  trailer: PdfDictionary;
  encryption: OpenedEncryption | undefined;
};

type Scan = {
  entries: Map<number, XrefEntry>;
  findings: RecoveryFindings;
  root: { objectNumber: number; generation: number } | undefined;
};

type ScanState = {
  readonly entries: Map<number, XrefEntry>;
  readonly catalogs: Map<number, CatalogCandidate>;
  readonly numericValues: Map<number, NumericValue>;
  indirectNumbers: LengthLookup['indirectNumbers'];
  readonly findings: RecoveryFindings;
  readonly handler: DocumentEncryption | undefined;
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
  let scan = scanObjects(bytes, checkDeadline, undefined);
  if (scan === undefined) return undefined;
  const encryption = recoverEncryption(bytes, scan.entries, scan.findings, checkDeadline);
  if (encryption !== undefined) scan = scanObjects(bytes, checkDeadline, encryption.handler);
  if (scan?.root === undefined) return undefined;
  const { entries, root } = scan;
  let highest = 0;
  for (const number of entries.keys()) {
    if (number > highest) highest = number;
  }
  const trailerEntries = new Map<string, PdfObject>([
    ['Size', highest + 1],
    ['Root', { kind: 'reference', objectNumber: root.objectNumber, generation: root.generation }],
  ]);
  return { entries, trailer: { kind: 'dictionary', entries: trailerEntries }, encryption };
}

function scanObjects(
  bytes: Uint8Array,
  checkDeadline: () => void,
  handler: DocumentEncryption | undefined,
): Scan | undefined {
  const state: ScanState = {
    entries: new Map(),
    catalogs: new Map(),
    numericValues: new Map(),
    indirectNumbers: undefined,
    findings: createRecoveryFindings(),
    handler,
    trailerRoot: undefined,
    definitionOrder: 0,
    scannedObjects: 0,
    failedCandidates: 0,
    failedTrailerBytes: bytes.length + MAX_FAILED_TRAILER_BYTES,
    remainingObjectStreamBytes: MAX_REBUILT_OBJECT_STREAM_BYTES,
    checkDeadline,
  };
  const failures = createFailedReads(bytes);
  let position = 0;

  while (position < bytes.length) {
    checkDeadline();
    const candidate = findNextCandidate(bytes, position);
    if (candidate === undefined) break;
    if (candidate.kind === 'trailer') {
      position = scanTrailer(bytes, candidate, state);
      continue;
    }
    const parsed = parseIndirect(bytes, candidate.headerStart, failures);
    if (parsed === undefined) {
      state.findings.damagedObjects.add(candidate.objectNumber);
      noteDamagedXrefStream(bytes, candidate.keywordEnd, state.findings);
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
    noteDefinition(state.findings, parsed, candidate.headerStart);
    recordDefinition(parsed.objectNumber, parsed.generation, parsed.value, state);
    state.entries.set(parsed.objectNumber, {
      kind: 'offset',
      offset: candidate.headerStart,
      generation: parsed.generation,
    });

    const value = parsed.value;
    if (isStream(value) && dictionaryType(value.dictionary) === 'XRef') {
      noteTrailer(state.findings, value.dictionary);
    }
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
    if (
      !located.exact &&
      containsStreamHeader(bytes, value.dataStart, located.objectEnd, failures)
    ) {
      throw new PdfError(
        'La reconstrucción de la xref es ambigua: hay otro stream antes del cierre',
      );
    }
    position = located.objectEnd;
    if (parsed.generation === 0 && dictionaryType(value.dictionary) === 'ObjStm') {
      scanObjectStream(value.dictionary, located.data, parsed.objectNumber, state);
    }
  }

  return { entries: state.entries, findings: state.findings, root: recoveredCatalog(state) };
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

function scanTrailer(
  bytes: Uint8Array,
  candidate: Extract<ScanCandidate, { kind: 'trailer' }>,
  state: ScanState,
): number {
  if (state.failedTrailerBytes <= 0) return candidate.keywordEnd;
  const end = Math.min(bytes.length, candidate.keywordEnd + MAX_TRAILER_BYTES);
  try {
    const lexer = new Lexer(bytes.subarray(0, end), candidate.keywordEnd);
    const value = new ObjectParser(lexer).parseObject();
    if (isDictionary(value)) {
      captureTrailerRoot(value, state);
      noteTrailer(state.findings, value);
      return lexer.position;
    }
  } catch (error) {
    if (error instanceof PdfUnrecoverableError) throw error;
    if (!(error instanceof PdfError)) throw error;
  }
  state.failedTrailerBytes -= end - candidate.keywordEnd;
  noteDamagedTrailer(bytes, candidate.keywordEnd, state.findings);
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
  if (dictionaryType(dictionary) === 'XRef') captureTrailerRoot(dictionary, state);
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
  const { handler } = state;
  let decoded: Uint8Array;
  try {
    const data = handler?.decryptStream(dictionary, encoded, streamNumber, 0, identity) ?? encoded;
    decoded = decodeStream(data, dictionary, identity, limit, handler !== undefined, {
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
  if (state.entries.size + stream.numbers.length > MAX_REBUILT_OBJECTS) {
    throw new PdfUnrecoverableError('Tope de objetos reconstruidos superado');
  }
  for (const [index, number] of stream.numbers.entries()) {
    state.entries.set(number, { kind: 'compressed', streamNumber, index });
    let value: PdfObject;
    try {
      value = readCompressedObject(stream, number, index);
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
