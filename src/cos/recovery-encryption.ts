import { type OpenedEncryption, openDocumentEncryption } from './encryption.ts';
import { isStream, parseIndirect } from './object-scan.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import {
  PdfError,
  PdfPasswordError,
  PdfStreamLimitError,
  PdfUnrecoverableError,
} from './pdf-error.ts';
import type { RecoveryFindings } from './recovery-findings.ts';
import { locateStreamData } from './stream-data.ts';
import { decodeStream } from './stream-decoder.ts';
import type { XrefEntry } from './xref-section.ts';

const MAX_AUTHENTICATION_ATTEMPTS = 64;
const FIRST_AES256_REVISION = 5;
const MAX_EVIDENCE_STREAMS = 32;
const MAX_EVIDENCE_BYTES = 1024 * 1024;
const MIN_TEXT_EVIDENCE_BYTES = 16;
const EMPTY_ID = new Uint8Array();

type Target = {
  readonly encrypt: PdfObject;
  readonly dictionary: PdfDictionary | undefined;
  readonly offset: number | undefined;
};

type Failures = {
  password: boolean;
  damage: PdfError | undefined;
};

export function recoverEncryption(
  bytes: Uint8Array,
  entries: Map<number, XrefEntry>,
  findings: RecoveryFindings,
  checkDeadline: () => void,
): OpenedEncryption | undefined {
  if (findings.encrypts.size === 0) {
    rejectOrphanEncryption(findings);
    return undefined;
  }
  const readsInClear = (): boolean =>
    findings.hasPlainTrailer && hasReadableStream(bytes, entries, checkDeadline);
  const failures: Failures = { password: false, damage: undefined };
  const ids = [...findings.ids.values()].reverse();
  let attempts = 0;

  for (const encrypt of [...findings.encrypts.values()].reverse()) {
    for (const target of targetsOf(encrypt, entries, findings)) {
      for (const id of needsId(target) ? [...ids, EMPTY_ID] : [EMPTY_ID]) {
        if (attempts >= MAX_AUTHENTICATION_ATTEMPTS) break;
        attempts += 1;
        checkDeadline();
        try {
          const opened = authenticate(bytes, entries, target, id);
          if (opened !== undefined) return readsInClear() ? undefined : opened;
        } catch (error) {
          if (error instanceof PdfUnrecoverableError || !(error instanceof PdfError)) throw error;
          if (!(error instanceof PdfPasswordError)) {
            failures.damage = error;
            break;
          }
          failures.password = true;
        }
      }
    }
  }

  if (readsInClear()) return undefined;
  throw unopenedError(failures, ids.length > 0);
}

function rejectOrphanEncryption(findings: RecoveryFindings): void {
  if (findings.hasTrailer) return;
  const orphan = findings.definitions.some(({ dictionary }) => {
    const filter = dictionary.entries.get('Filter');
    return (
      typeof filter === 'object' &&
      filter?.kind === 'name' &&
      filter.value === 'Standard' &&
      dictionary.entries.has('O') &&
      dictionary.entries.has('U')
    );
  });
  if (orphan) {
    throw new PdfError('El documento está cifrado y se ha perdido el tráiler que lo describe');
  }
}

function targetsOf(
  encrypt: PdfObject,
  entries: ReadonlyMap<number, XrefEntry>,
  findings: RecoveryFindings,
): Target[] {
  if (typeof encrypt !== 'object' || encrypt?.kind !== 'reference') {
    const dictionary =
      typeof encrypt === 'object' && encrypt?.kind === 'dictionary' ? encrypt : undefined;
    return [{ encrypt, dictionary, offset: undefined }];
  }
  const targets: Target[] = [];
  for (const definition of findings.definitions.toReversed()) {
    if (
      definition.objectNumber === encrypt.objectNumber &&
      definition.generation === encrypt.generation
    ) {
      targets.push({ encrypt, dictionary: definition.dictionary, offset: definition.offset });
    }
  }
  const current = entries.get(encrypt.objectNumber);
  if (!targets.some((target) => current?.kind === 'offset' && current.offset === target.offset)) {
    targets.unshift({ encrypt, dictionary: undefined, offset: undefined });
  }
  return targets;
}

function needsId(target: Target): boolean {
  const revision = target.dictionary?.entries.get('R');
  return typeof revision !== 'number' || revision < FIRST_AES256_REVISION;
}

function authenticate(
  bytes: Uint8Array,
  entries: Map<number, XrefEntry>,
  target: Target,
  id: Uint8Array,
): OpenedEncryption | undefined {
  const { encrypt, offset } = target;
  const trailer: PdfDictionary = {
    kind: 'dictionary',
    entries: new Map<string, PdfObject>([
      ['Encrypt', encrypt],
      ['ID', { kind: 'array', items: [{ kind: 'string', bytes: id }] }],
    ]),
  };
  if (offset === undefined || typeof encrypt !== 'object' || encrypt?.kind !== 'reference') {
    return openDocumentEncryption(bytes, entries, trailer);
  }
  const { objectNumber, generation } = encrypt;
  const current = entries.get(objectNumber);
  entries.set(objectNumber, { kind: 'offset', offset, generation });
  try {
    const opened = openDocumentEncryption(bytes, entries, trailer);
    if (opened === undefined || (current?.kind === 'offset' && current.offset === offset)) {
      return opened;
    }
    return { handler: opened.handler, encryptObjectNumber: undefined };
  } finally {
    if (current !== undefined) entries.set(objectNumber, current);
  }
}

function unopenedError(failures: Failures, hasId: boolean): PdfError {
  if (failures.password) {
    return hasId
      ? new PdfPasswordError('El documento cifrado requiere una contraseña de usuario')
      : new PdfPasswordError(
          'El documento cifrado requiere una contraseña de usuario, o falta /ID en su tráiler',
        );
  }
  const cause = failures.damage;
  return new PdfError(
    `Diccionario de cifrado inválido o perdido al reconstruir la xref: ${cause?.message ?? 'no hay ninguno utilizable'}`,
    undefined,
    { cause },
  );
}

function hasReadableStream(
  bytes: Uint8Array,
  entries: ReadonlyMap<number, XrefEntry>,
  checkDeadline: () => void,
): boolean {
  let examined = 0;
  for (const entry of entries.values()) {
    if (entry.kind !== 'offset') continue;
    checkDeadline();
    const parsed = parseIndirect(bytes, entry.offset);
    if (parsed === undefined || !isStream(parsed.value)) continue;
    const { dictionary } = parsed.value;
    const type = nameOf(dictionary.entries.get('Type'));
    if (type === 'XRef' || type === 'Metadata') continue;
    const length = dictionary.entries.get('Length');
    try {
      const { data } = locateStreamData(bytes, parsed.value, length);
      if (isReadable(dictionary, data, checkDeadline)) return true;
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
    }
    examined += 1;
    if (examined >= MAX_EVIDENCE_STREAMS) break;
  }
  return false;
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
