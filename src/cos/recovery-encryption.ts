import {
  type DocumentEncryption,
  type OpenedEncryption,
  openDocumentEncryption,
} from './encryption.ts';
import { findNextCandidate } from './object-scan.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { PdfError, PdfPasswordError, PdfUnrecoverableError } from './pdf-error.ts';
import { hasReadableStream } from './recovery-evidence.ts';
import type { RecoveryFindings } from './recovery-findings.ts';
import type { XrefEntry } from './xref-section.ts';

const MAX_AUTHENTICATION_ATTEMPTS = 64;
const FIRST_AES256_REVISION = 5;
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
  const readsInClear = (handler?: DocumentEncryption): boolean =>
    hasReadableStream(bytes, entries, checkDeadline, handler);
  const encrypts = [...findings.encrypts.values()]
    .reverse()
    .filter((encrypt) => !findings.hasPlainTrailer || !isAbsent(bytes, entries, encrypt));
  if (encrypts.length === 0) {
    if (isOrphaned(findings) && !readsInClear()) {
      throw new PdfError('El documento está cifrado y se ha perdido el tráiler que lo describe');
    }
    return undefined;
  }
  const failures: Failures = { password: false, damage: undefined };
  const ids = [...findings.ids.values()].reverse();
  let attempts = 0;

  for (const encrypt of encrypts) {
    for (const target of targetsOf(encrypt, entries, findings)) {
      for (const id of needsId(target) ? [...ids, EMPTY_ID] : [EMPTY_ID]) {
        if (attempts >= MAX_AUTHENTICATION_ATTEMPTS) break;
        attempts += 1;
        checkDeadline();
        try {
          const opened = authenticate(bytes, entries, target, id);
          if (opened !== undefined) {
            return findings.hasPlainTrailer && readsInClear(opened.handler) ? undefined : opened;
          }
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

  if (findings.hasPlainTrailer && readsInClear()) return undefined;
  throw unopenedError(failures, ids.length > 0);
}

function isOrphaned(findings: RecoveryFindings): boolean {
  if (findings.hasTrailer) return false;
  return findings.definitions.some(({ dictionary }) => {
    const filter = dictionary.entries.get('Filter');
    return (
      typeof filter === 'object' &&
      filter?.kind === 'name' &&
      filter.value === 'Standard' &&
      dictionary.entries.has('O') &&
      dictionary.entries.has('U')
    );
  });
}

function isAbsent(
  bytes: Uint8Array,
  entries: ReadonlyMap<number, XrefEntry>,
  encrypt: PdfObject,
): boolean {
  if (typeof encrypt !== 'object' || encrypt?.kind !== 'reference') return false;
  const { objectNumber, generation } = encrypt;
  if (entries.has(objectNumber)) return false;
  let position = 0;
  while (position < bytes.length) {
    const candidate = findNextCandidate(bytes, position);
    if (candidate === undefined) break;
    if (
      candidate.kind === 'object' &&
      candidate.objectNumber === objectNumber &&
      candidate.generation === generation
    ) {
      return false;
    }
    position = candidate.keywordEnd;
  }
  return true;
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
