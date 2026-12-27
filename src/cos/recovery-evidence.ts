import type { DocumentEncryption } from './encryption.ts';
import { asReference, isStream, parseIndirect } from './object-scan.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { PdfError, PdfStreamLimitError } from './pdf-error.ts';
import { locateStreamData } from './stream-data.ts';
import { decodeStream } from './stream-decoder.ts';
import type { XrefEntry } from './xref-section.ts';

const MAX_EVIDENCE_STREAMS = 32;
const MAX_EVIDENCE_BYTES = 1024 * 1024;
const MIN_TEXT_EVIDENCE_BYTES = 16;

type EvidenceStream = {
  readonly objectNumber: number;
  readonly generation: number;
  readonly dictionary: PdfDictionary;
  readonly data: Uint8Array;
};

export function hasReadableStream(
  bytes: Uint8Array,
  entries: ReadonlyMap<number, XrefEntry>,
  checkDeadline: () => void,
  handler: DocumentEncryption | undefined,
): boolean {
  let examined = 0;
  for (const [objectNumber, entry] of entries) {
    if (entry.kind !== 'offset') continue;
    checkDeadline();
    const parsed = parseIndirect(bytes, entry.offset);
    if (parsed === undefined || !isStream(parsed.value)) continue;
    const { dictionary } = parsed.value;
    const typeEntry = dictionary.entries.get('Type');
    if (asReference(typeEntry) !== undefined) continue;
    const type = nameOf(typeEntry);
    if (type === 'XRef' || (handler === undefined && type === 'Metadata')) continue;
    try {
      const length = dictionary.entries.get('Length');
      const { data } = locateStreamData(bytes, parsed.value, length);
      const stream = { objectNumber, generation: entry.generation, dictionary, data };
      if (handler !== undefined && leavesIntact(handler, stream)) continue;
      if (isReadable(dictionary, data, checkDeadline)) return true;
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
    }
    examined += 1;
    if (examined >= MAX_EVIDENCE_STREAMS) break;
  }
  return false;
}

function leavesIntact(handler: DocumentEncryption, stream: EvidenceStream): boolean {
  const { dictionary, data, objectNumber, generation } = stream;
  try {
    const decrypted = handler.decryptStream(
      dictionary,
      data,
      objectNumber,
      generation,
      (object) => object,
    );
    return decrypted === data;
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return false;
  }
}

function isReadable(
  dictionary: PdfDictionary,
  data: Uint8Array,
  checkDeadline: () => void,
): boolean {
  const filter = dictionary.entries.get('Filter');
  if (filter === undefined) return data.length >= MIN_TEXT_EVIDENCE_BYTES && isText(data);
  const first = typeof filter === 'object' && filter?.kind === 'array' ? filter.items[0] : filter;
  if (nameOf(first) !== 'FlateDecode') return false;
  const flate: PdfDictionary = {
    kind: 'dictionary',
    entries: new Map<string, PdfObject>([['Filter', { kind: 'name', value: 'FlateDecode' }]]),
  };
  try {
    decodeStream(data, flate, (object) => object, MAX_EVIDENCE_BYTES, false, {
      work: checkDeadline,
    });
    return true;
  } catch (error) {
    if (error instanceof PdfStreamLimitError) return true;
    if (error instanceof PdfError) return false;
    throw error;
  }
}

function nameOf(value: PdfObject | undefined): string | undefined {
  return typeof value === 'object' && value?.kind === 'name' ? value.value : undefined;
}

function isText(data: Uint8Array): boolean {
  return data
    .subarray(0, MAX_EVIDENCE_BYTES)
    .every((byte) => (byte >= 0x20 && byte < 0x7f) || byte === 9 || byte === 10 || byte === 13);
}
