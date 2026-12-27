import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import { findNextCandidate, isDictionary, type ParsedIndirectObject } from './object-scan.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { PdfError, PdfUnrecoverableError } from './pdf-error.ts';

const MAX_ENCRYPT_CANDIDATES = 16;
const MAX_ID_CANDIDATES = 8;
const MAX_ID_BYTES = 256;
const MAX_SECURITY_DEFINITIONS = 64;
const MAX_DAMAGED_TRAILER_BYTES = 64 * 1024;

export type SecurityDefinition = {
  readonly objectNumber: number;
  readonly generation: number;
  readonly offset: number;
  readonly dictionary: PdfDictionary;
};

export type RecoveryFindings = {
  readonly encrypts: Map<string, PdfObject>;
  readonly ids: Map<string, Uint8Array>;
  readonly definitions: SecurityDefinition[];
  readonly damagedObjects: Set<number>;
  hasTrailer: boolean;
  hasPlainTrailer: boolean;
};

export function createRecoveryFindings(): RecoveryFindings {
  return {
    encrypts: new Map(),
    ids: new Map(),
    definitions: [],
    damagedObjects: new Set(),
    hasTrailer: false,
    hasPlainTrailer: false,
  };
}

export function noteTrailer(findings: RecoveryFindings, trailer: PdfDictionary): void {
  findings.hasTrailer = true;
  const encrypt = trailer.entries.get('Encrypt');
  if (encrypt !== undefined) noteEncrypt(findings, encrypt);
  else if (trailer.entries.has('Root')) findings.hasPlainTrailer = true;
  noteId(findings, trailer.entries.get('ID'));
}

export function noteDefinition(
  findings: RecoveryFindings,
  object: ParsedIndirectObject,
  offset: number,
): void {
  const { objectNumber, generation, value } = object;
  if (!isDictionary(value) || !value.entries.has('R') || !value.entries.has('Filter')) return;
  findings.definitions.push({ objectNumber, generation, offset, dictionary: value });
  if (findings.definitions.length > MAX_SECURITY_DEFINITIONS) findings.definitions.shift();
}

export function noteDamagedTrailer(
  bytes: Uint8Array,
  start: number,
  findings: RecoveryFindings,
): void {
  const entries = salvageEntries(bytes, start);
  const encrypt = entries.get('Encrypt');
  if (encrypt !== undefined) {
    findings.hasTrailer = true;
    noteEncrypt(findings, encrypt);
  }
  noteId(findings, entries.get('ID'));
}

export function noteDamagedXrefStream(
  bytes: Uint8Array,
  start: number,
  findings: RecoveryFindings,
): void {
  const entries = salvageEntries(bytes, start);
  const type = entries.get('Type');
  if (typeof type !== 'object' || type?.kind !== 'name' || type.value !== 'XRef') return;
  noteDamagedTrailer(bytes, start, findings);
}

function noteEncrypt(findings: RecoveryFindings, value: PdfObject): void {
  remember(findings.encrypts, encryptKey(value), value, MAX_ENCRYPT_CANDIDATES);
}

function noteId(findings: RecoveryFindings, value: PdfObject | undefined): void {
  if (typeof value !== 'object' || value?.kind !== 'array') return;
  const first = value.items[0];
  if (typeof first !== 'object' || first?.kind !== 'string') return;
  if (first.bytes.length > MAX_ID_BYTES) return;
  const id = new Uint8Array(first.bytes);
  remember(findings.ids, id.join(' '), id, MAX_ID_CANDIDATES);
}

function remember<T>(values: Map<string, T>, key: string, value: T, maximum: number): void {
  values.delete(key);
  values.set(key, value);
  if (values.size <= maximum) return;
  const oldest = values.keys().next();
  if (!oldest.done) values.delete(oldest.value);
}

function encryptKey(value: PdfObject): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  switch (value.kind) {
    case 'reference':
      return `${value.objectNumber} ${value.generation} R`;
    case 'name':
      return `/${JSON.stringify(value.value)}`;
    case 'string':
      return `<${value.bytes.join(' ')}>`;
    case 'array':
      return `[${value.items.map(encryptKey).join(',')}]`;
    case 'dictionary':
      return `<<${[...value.entries]
        .map(([name, entry]) => `${JSON.stringify(name)}:${encryptKey(entry)}`)
        .sort()
        .join(',')}>>`;
    case 'stream':
      return `stream ${value.dataStart}`;
  }
}

function salvageEntries(bytes: Uint8Array, start: number): Map<string, PdfObject> {
  const next = findNextCandidate(bytes, start);
  const end = Math.min(next?.start ?? bytes.length, start + MAX_DAMAGED_TRAILER_BYTES);
  const lexer = new Lexer(bytes.subarray(0, end), start);
  const parser = new ObjectParser(lexer);
  const entries = new Map<string, PdfObject>();
  let key: string | undefined;
  while (lexer.position < end) {
    const position = lexer.position;
    try {
      if (key !== undefined) {
        const name = key;
        key = undefined;
        entries.set(name, null);
        if (name === 'ID') entries.set(name, salvageId(lexer, parser));
        else entries.set(name, parser.parseObject());
        continue;
      }
      const token = lexer.nextToken();
      if (token.kind === 'end') break;
      if (token.kind === 'keyword' && (token.value === 'stream' || token.value === 'endobj')) break;
      if (token.kind === 'name' && isTrailerKey(token.value)) key = token.value;
    } catch (error) {
      if (error instanceof PdfUnrecoverableError) throw error;
      if (!(error instanceof PdfError)) throw error;
      if (lexer.position <= position) break;
    }
  }
  return entries;
}

function salvageId(lexer: Lexer, parser: ObjectParser): PdfObject {
  if (lexer.nextToken().kind !== 'array-open') return null;
  return { kind: 'array', items: [parser.parseObject()] };
}

function isTrailerKey(name: string): boolean {
  return name === 'Encrypt' || name === 'ID' || name === 'Type';
}
