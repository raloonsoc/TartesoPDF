import {
  authenticateClassic,
  authenticateModern,
  validateModernPermissions,
} from './encryption-crypto.ts';
import {
  createEncryptionResolver,
  type EncryptionResolver,
  readRawIndirectObject,
} from './encryption-references.ts';
import {
  asDictionary,
  asName,
  optionalInteger,
  readTrailerId,
  requireInteger,
  requireName,
  requireString,
  resolveEntry,
} from './encryption-values.ts';
import type { FileBytes } from './file-bytes.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { PdfError, PdfOffsetError, PdfPasswordError } from './pdf-error.ts';
import type { XrefLookup } from './xref-entries.ts';

const FIRST_CRYPT_FILTER_REVISION = 4;
const EMPTY_PASSWORD = new Uint8Array();
const MIN_CLASSIC_KEY_BITS = 40;
const MAX_CLASSIC_KEY_BITS = 128;
const KEY_BITS_STEP = 8;
const AES128_KEY_BITS = 128;
const AES256_KEY_BITS = 256;
const CLASSIC_OWNER_LENGTH = 32;
const CLASSIC_USER_LENGTH = 32;
const MODERN_HASH_LENGTH = 48;
const MODERN_PADDED_HASH_LENGTH = 127;
const MODERN_HASH_PADDING_LENGTH = 79;
const MODERN_KEY_LENGTH = 32;
const PERMISSIONS_LENGTH = 16;
const MIN_PERMISSIONS = -2_147_483_648;
const MAX_PERMISSIONS = 0xffff_ffff;

export type CipherKind = 'identity' | 'rc4' | 'aes128' | 'aes256';

export type CryptFilterSpec = {
  readonly kind: CipherKind;
  readonly keyBytes: number | null;
};

export type EncryptionConfig = {
  readonly revision: number;
  readonly keyBits: number;
  readonly encryptMetadata: boolean;
  readonly cryptFilters: ReadonlyMap<string, CryptFilterSpec>;
  readonly stringFilterName: string;
  readonly streamFilterName: string;
};

export type OpenedStandardSecurity = {
  readonly config: EncryptionConfig;
  readonly fileKey: Uint8Array | undefined;
  readonly encryptObjectNumber: number | undefined;
};

export function openStandardSecurity(
  file: FileBytes,
  entries: XrefLookup,
  trailer: PdfDictionary,
): OpenedStandardSecurity | undefined {
  const raw = readEncryptionDictionary(file, entries, trailer);
  if (raw === undefined) return undefined;
  const { dictionary, objectNumber } = raw;
  const resolve = createEncryptionResolver(file, entries);
  const handlerName = requireName(dictionary, 'Filter', 'el diccionario de cifrado', resolve);
  if (handlerName !== 'Standard') {
    throw new PdfError(`Manejador de seguridad no admitido: /${handlerName}`);
  }
  const version = requireInteger(dictionary, 'V', 'el diccionario de cifrado', resolve);
  const revision = requireInteger(dictionary, 'R', 'el diccionario de cifrado', resolve);
  validateVersionRevision(version, revision);
  const encryptMetadata = revision >= 4 ? readEncryptMetadata(dictionary, resolve) : true;
  const id = readTrailerId(trailer);
  const permissions = readPermissions(dictionary, resolve);
  const config = parseConfig(dictionary, revision, encryptMetadata, resolve);

  let fileKey: Uint8Array | undefined;
  if (revision <= 4) {
    const ownerValue = requireString(dictionary, 'O', CLASSIC_OWNER_LENGTH, resolve);
    const userValue = requireString(dictionary, 'U', CLASSIC_USER_LENGTH, resolve);
    fileKey = authenticateClassic({
      password: EMPTY_PASSWORD,
      ownerValue,
      userValue,
      permissions,
      id,
      revision,
      keyBits: config.keyBits,
      encryptMetadata,
    });
  } else {
    const userValue = readModernHashString(dictionary, 'U', resolve);
    if (userValue === undefined) throw new PdfError('Falta /U en el diccionario de cifrado');
    if (readModernHashString(dictionary, 'O', resolve) === undefined) {
      throw new PdfError('Falta /O en el diccionario de cifrado');
    }
    const encryptedUserKey = requireString(dictionary, 'UE', MODERN_KEY_LENGTH, resolve);
    requireString(dictionary, 'OE', MODERN_KEY_LENGTH, resolve);
    const encryptedPermissions = requireString(dictionary, 'Perms', PERMISSIONS_LENGTH, resolve);
    fileKey = authenticateModern({
      password: EMPTY_PASSWORD,
      revision,
      userValue,
      encryptedUserKey,
    });
    if (
      fileKey !== undefined &&
      !validateModernPermissions(fileKey, encryptedPermissions, permissions, encryptMetadata)
    ) {
      throw new PdfError(
        '/Perms no coincide con /P, /EncryptMetadata o el formato del documento cifrado',
      );
    }
  }
  if (fileKey === undefined && encryptsByDefault(config)) throw passwordRequiredError();

  return { config, fileKey, encryptObjectNumber: objectNumber };
}

function encryptsByDefault({ revision, cryptFilters, ...config }: EncryptionConfig): boolean {
  if (revision < FIRST_CRYPT_FILTER_REVISION) return true;
  return [config.streamFilterName, config.stringFilterName].some(
    (name) => name !== 'Identity' && cryptFilters.get(name)?.kind !== 'identity',
  );
}

export function passwordRequiredError(): PdfPasswordError {
  return new PdfPasswordError('El documento cifrado requiere una contraseña de usuario');
}

function readEncryptionDictionary(
  file: FileBytes,
  entries: XrefLookup,
  trailer: PdfDictionary,
): { dictionary: PdfDictionary; objectNumber: number | undefined } | undefined {
  const value = trailer.entries.get('Encrypt');
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) {
    throw new PdfError('El diccionario de cifrado debe ser un diccionario o una referencia');
  }
  if (value.kind === 'dictionary') {
    return { dictionary: value, objectNumber: undefined };
  }
  if (value.kind !== 'reference') {
    throw new PdfError('El diccionario de cifrado debe ser un diccionario o una referencia');
  }
  let dictionary: PdfObject;
  try {
    dictionary = readRawIndirectObject(file, entries, value);
  } catch (error) {
    if (error instanceof PdfOffsetError) {
      throw new PdfOffsetError('Diccionario de cifrado inválido', undefined, { cause: error });
    }
    if (error instanceof PdfError) {
      throw new PdfError('Diccionario de cifrado inválido', undefined, { cause: error });
    }
    throw error;
  }
  if (typeof dictionary !== 'object' || dictionary === null || dictionary.kind !== 'dictionary') {
    throw new PdfError('Se esperaba un diccionario en /Encrypt');
  }
  return { dictionary, objectNumber: value.objectNumber };
}

function readModernHashString(
  dictionary: PdfDictionary,
  key: string,
  resolve: EncryptionResolver,
): Uint8Array | undefined {
  const value = resolveEntry(dictionary, key, resolve);
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || value.kind !== 'string') {
    throw new PdfError(`Se esperaba una cadena en /${key} del diccionario de cifrado`);
  }
  const bytes = value.bytes;
  if (bytes.length !== MODERN_HASH_LENGTH && bytes.length !== MODERN_PADDED_HASH_LENGTH) {
    throw new PdfError(`Longitud inválida en /${key} del diccionario de cifrado`);
  }
  if (bytes.length === MODERN_PADDED_HASH_LENGTH) {
    for (
      let index = MODERN_HASH_LENGTH;
      index < MODERN_HASH_LENGTH + MODERN_HASH_PADDING_LENGTH;
      index += 1
    ) {
      if (bytes[index] !== 0) {
        throw new PdfError(`Relleno inválido en /${key} del diccionario de cifrado`);
      }
    }
  }
  return new Uint8Array(bytes.subarray(0, MODERN_HASH_LENGTH));
}

function validateVersionRevision(version: number, revision: number): void {
  if (version === 3) throw new PdfError('Versión de cifrado /V 3 no admitida');
  if (revision < 2 || revision > 6) {
    throw new PdfError(`Revisión de cifrado no admitida: ${revision}`);
  }
  const valid =
    (revision === 2 && version === 1) ||
    (revision === 3 && version === 2) ||
    (revision === 4 && version === 4) ||
    ((revision === 5 || revision === 6) && version === 5);
  if (!valid) {
    throw new PdfError(
      `Combinación de versión /V ${version} y revisión /R ${revision} no admitida`,
    );
  }
}

function parseConfig(
  dictionary: PdfDictionary,
  revision: number,
  encryptMetadata: boolean,
  resolve: EncryptionResolver,
): EncryptionConfig {
  const lengthValue = optionalInteger(dictionary, 'Length', 'el diccionario de cifrado', resolve);
  if (revision === 2) {
    if (lengthValue !== undefined && lengthValue !== 40) {
      throw new PdfError('/Length debe ser 40 en revisión 2');
    }
    return classicConfig(revision, 40, encryptMetadata);
  }
  if (revision === 3) {
    const keyBits = lengthValue ?? 40;
    validateClassicKeyBits(keyBits);
    return classicConfig(revision, keyBits, encryptMetadata);
  }
  if (revision === 4) {
    if (lengthValue !== undefined) validateClassicKeyBits(lengthValue);
    const cryptFilters = parseCryptFilters(dictionary, resolve);
    const stringFilterName = readFilterName(dictionary, 'StrF', resolve);
    const streamFilterName = readFilterName(dictionary, 'StmF', resolve);
    requireFilterName(stringFilterName, cryptFilters);
    requireFilterName(streamFilterName, cryptFilters);
    for (const [name, filter] of cryptFilters) {
      if (filter.kind === 'aes256') {
        throw new PdfError(`Método criptográfico /AESV3 no admitido en revisión 4 (/CF ${name})`);
      }
    }
    const keyBits = resolveRevision4KeyBits(lengthValue, cryptFilters);
    for (const [name, filter] of cryptFilters) {
      if (filter.kind === 'aes128' && keyBits !== AES128_KEY_BITS) {
        throw new PdfError(`El filtro criptográfico /${name} AESV2 requiere /Length 128`);
      }
      if (filter.kind === 'rc4' && filter.keyBytes !== null && filter.keyBytes * 8 !== keyBits) {
        throw new PdfError(`/Length no coincide con el filtro criptográfico /${name}`);
      }
    }
    return {
      revision,
      keyBits,
      encryptMetadata,
      cryptFilters,
      stringFilterName,
      streamFilterName,
    };
  }
  if (lengthValue !== undefined && lengthValue !== AES256_KEY_BITS) {
    throw new PdfError(`/Length debe ser 256 en revisión ${revision}`);
  }
  const cryptFilters = parseCryptFilters(dictionary, resolve);
  const stringFilterName = readFilterName(dictionary, 'StrF', resolve);
  const streamFilterName = readFilterName(dictionary, 'StmF', resolve);
  requireFilterName(stringFilterName, cryptFilters);
  requireFilterName(streamFilterName, cryptFilters);
  for (const [name, filter] of cryptFilters) {
    if (filter.kind !== 'identity' && filter.kind !== 'aes256') {
      throw new PdfError(`Método criptográfico no admitido en revisión ${revision} (/CF ${name})`);
    }
  }
  return {
    revision,
    keyBits: AES256_KEY_BITS,
    encryptMetadata,
    cryptFilters,
    stringFilterName,
    streamFilterName,
  };
}

function classicConfig(
  revision: number,
  keyBits: number,
  encryptMetadata: boolean,
): EncryptionConfig {
  return {
    revision,
    keyBits,
    encryptMetadata,
    cryptFilters: new Map(),
    stringFilterName: 'Identity',
    streamFilterName: 'Identity',
  };
}

function validateClassicKeyBits(keyBits: number): void {
  if (
    keyBits < MIN_CLASSIC_KEY_BITS ||
    keyBits > MAX_CLASSIC_KEY_BITS ||
    keyBits % KEY_BITS_STEP !== 0
  ) {
    throw new PdfError('/Length fuera de rango para el cifrado RC4');
  }
}

function resolveRevision4KeyBits(
  lengthValue: number | undefined,
  cryptFilters: ReadonlyMap<string, CryptFilterSpec>,
): number {
  if (lengthValue !== undefined) return lengthValue;
  const requiredBits = new Set<number>();
  for (const filter of cryptFilters.values()) {
    if (filter.kind === 'aes128') requiredBits.add(AES128_KEY_BITS);
    else if (filter.kind === 'rc4' && filter.keyBytes !== null) {
      requiredBits.add(filter.keyBytes * 8);
    }
  }
  if (requiredBits.size > 1) {
    throw new PdfError('/Length de los filtros criptográficos no coincide');
  }
  const first = requiredBits.values().next();
  const keyBits = first.done ? 40 : first.value;
  validateClassicKeyBits(keyBits);
  return keyBits;
}

function parseCryptFilters(
  dictionary: PdfDictionary,
  resolve: EncryptionResolver,
): Map<string, CryptFilterSpec> {
  const filters = new Map<string, CryptFilterSpec>();
  const value = resolveEntry(dictionary, 'CF', resolve);
  if (value === undefined) return filters;
  const cf = asDictionary(value, '/CF del diccionario de cifrado');
  for (const [name, entry] of cf.entries) {
    if (name === 'Identity') continue;
    const filter = asDictionary(resolve(entry), `el filtro criptográfico /${name}`);
    filters.set(name, parseCryptFilter(name, filter, resolve));
  }
  return filters;
}

function parseCryptFilter(
  name: string,
  dictionary: PdfDictionary,
  resolve: EncryptionResolver,
): CryptFilterSpec {
  const context = `el filtro criptográfico /${name}`;
  const typeValue = resolveEntry(dictionary, 'Type', resolve);
  if (typeValue !== undefined) {
    const type = asName(typeValue, `el tipo de ${context}`);
    if (type.value !== 'CryptFilter') throw new PdfError(`Tipo inválido en ${context}`);
  }
  const cfmValue = resolveEntry(dictionary, 'CFM', resolve);
  const cfm = cfmValue === undefined ? 'None' : asName(cfmValue, `/CFM de ${context}`).value;
  let kind: CipherKind;
  switch (cfm) {
    case 'None':
      kind = 'identity';
      break;
    case 'V2':
      kind = 'rc4';
      break;
    case 'AESV2':
      kind = 'aes128';
      break;
    case 'AESV3':
      kind = 'aes256';
      break;
    default:
      throw new PdfError(`Método criptográfico no admitido: /${cfm}`);
  }
  const authEvent = resolveEntry(dictionary, 'AuthEvent', resolve);
  if (authEvent !== undefined) {
    const eventName = asName(authEvent, `el evento de autenticación de ${context}`);
    if (eventName.value !== 'DocOpen' && eventName.value !== 'EFOpen') {
      throw new PdfError(`Evento de autenticación inválido en ${context}`);
    }
  }
  const lengthValue = optionalInteger(dictionary, 'Length', context, resolve);
  const keyBytes =
    lengthValue === undefined ? defaultKeyBytes(kind) : normalizeFilterLength(lengthValue, kind);
  return { kind, keyBytes };
}

function defaultKeyBytes(kind: CipherKind): number | null {
  if (kind === 'aes128') return 16;
  if (kind === 'aes256') return 32;
  return null;
}

function normalizeFilterLength(length: number, kind: CipherKind): number | null {
  if (kind === 'identity') {
    if (length <= 0 || length > 256) {
      throw new PdfError('/Length fuera de rango en el filtro criptográfico');
    }
    return null;
  }
  if (kind === 'aes128') {
    if (length !== 16 && length !== 128) {
      throw new PdfError('/Length inválido para el filtro criptográfico AESV2');
    }
    return 16;
  }
  if (kind === 'aes256') {
    if (length !== 32 && length !== 256) {
      throw new PdfError('/Length inválido para el filtro criptográfico AESV3');
    }
    return 32;
  }
  if (length >= 5 && length <= 16) return length;
  if (length >= 40 && length <= 128 && length % KEY_BITS_STEP === 0) return length / 8;
  throw new PdfError('/Length fuera de rango en el filtro criptográfico');
}

function readFilterName(
  dictionary: PdfDictionary,
  key: string,
  resolve: EncryptionResolver,
): string {
  const value = resolveEntry(dictionary, key, resolve);
  if (value === undefined) return 'Identity';
  return asName(value, `/${key} del diccionario de cifrado`).value;
}

function requireFilterName(name: string, filters: ReadonlyMap<string, CryptFilterSpec>): void {
  if (name !== 'Identity' && !filters.has(name)) {
    throw new PdfError(`Filtro criptográfico desconocido: /${name}`);
  }
}

function readEncryptMetadata(dictionary: PdfDictionary, resolve: EncryptionResolver): boolean {
  const value = resolveEntry(dictionary, 'EncryptMetadata', resolve);
  if (value === undefined) return true;
  if (typeof value !== 'boolean') throw new PdfError('/EncryptMetadata debe ser booleano');
  return value;
}

function readPermissions(dictionary: PdfDictionary, resolve: EncryptionResolver): number {
  const value = resolveEntry(dictionary, 'P', resolve);
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < MIN_PERMISSIONS ||
    value > MAX_PERMISSIONS
  ) {
    throw new PdfError('/P inválido en el diccionario de cifrado');
  }
  return value | 0;
}
