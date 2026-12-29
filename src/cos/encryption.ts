import {
  AES_BLOCK_BYTES,
  decryptAesCbc,
  decryptRc4,
  deriveObjectKey,
} from './encryption-crypto.ts';
import {
  type CipherKind,
  type EncryptionConfig,
  openStandardSecurity,
  passwordRequiredError,
} from './encryption-dictionary.ts';
import type { FileBytes } from './file-bytes.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { PdfError, PdfUnrecoverableError } from './pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES } from './stream-data.ts';
import { MAX_FILTERS } from './stream-decoder.ts';
import type { XrefLookup } from './xref-entries.ts';

const AES_STREAM_OVERHEAD_BYTES = 2 * AES_BLOCK_BYTES;

export type DocumentEncryption = {
  decryptString(bytes: Uint8Array, objectNumber: number, generation: number): Uint8Array;
  decryptStream(
    dictionary: PdfDictionary,
    data: Uint8Array,
    objectNumber: number,
    generation: number,
    resolve: (object: PdfObject) => PdfObject,
  ): Uint8Array;
};

export type OpenedEncryption = {
  readonly handler: DocumentEncryption;
  readonly encryptObjectNumber: number | undefined;
};

export function openDocumentEncryption(
  file: FileBytes,
  entries: XrefLookup,
  trailer: PdfDictionary,
): OpenedEncryption | undefined {
  const opened = openStandardSecurity(file, entries, trailer);
  if (opened === undefined) return undefined;
  return {
    handler: createHandler(opened.config, opened.fileKey),
    encryptObjectNumber: opened.encryptObjectNumber,
  };
}

function checkDecryptedStreamSize(kind: CipherKind, length: number): void {
  if (kind === 'identity') return;
  const overhead = kind === 'aes128' || kind === 'aes256' ? AES_STREAM_OVERHEAD_BYTES : 0;
  if (length > MAX_DECODED_STREAM_BYTES + overhead) {
    throw new PdfUnrecoverableError(
      `El stream supera el tope de ${MAX_DECODED_STREAM_BYTES} bytes`,
    );
  }
}

function createHandler(
  config: EncryptionConfig,
  fileKey: Uint8Array | undefined,
): DocumentEncryption {
  const decryptData = (
    kind: CipherKind,
    data: Uint8Array,
    objectNumber: number,
    generation: number,
  ): Uint8Array => {
    if (kind === 'identity') return data;
    if (fileKey === undefined) throw passwordRequiredError();
    switch (kind) {
      case 'rc4': {
        const key =
          config.revision >= 5
            ? fileKey
            : deriveObjectKey(fileKey, objectNumber, generation, false);
        return decryptRc4(key, data);
      }
      case 'aes128': {
        const key = deriveObjectKey(fileKey, objectNumber, generation, true);
        return decryptAesCbc(key, data);
      }
      case 'aes256':
        return decryptAesCbc(fileKey, data);
    }
  };
  const resolveFilterName = (name: string): CipherKind => {
    if (name === 'Identity') return 'identity';
    if (config.revision < 4) {
      throw new PdfError(`Filtro criptográfico desconocido: /${name}`);
    }
    const filter = config.cryptFilters.get(name);
    if (filter === undefined) throw new PdfError(`Filtro criptográfico desconocido: /${name}`);
    return filter.kind;
  };
  return {
    decryptString(bytes, objectNumber, generation) {
      const kind = config.revision < 4 ? 'rc4' : resolveFilterName(config.stringFilterName);
      return decryptData(kind, bytes, objectNumber, generation);
    },
    decryptStream(dictionary, data, objectNumber, generation, resolve) {
      if (
        config.revision >= 4 &&
        !config.encryptMetadata &&
        isMetadataDictionary(dictionary, resolve)
      ) {
        return data;
      }
      if (config.revision < 4) {
        const override = streamCryptFilterName(dictionary, resolve);
        if (override === undefined) {
          checkDecryptedStreamSize('rc4', data.length);
          return decryptData('rc4', data, objectNumber, generation);
        }
        if (override === 'Identity') return data;
        throw new PdfError(`Filtro criptográfico desconocido: /${override}`);
      }
      const override = streamCryptFilterName(dictionary, resolve);
      const kind = resolveFilterName(override ?? config.streamFilterName);
      checkDecryptedStreamSize(kind, data.length);
      if ((kind === 'aes128' || kind === 'aes256') && data.length === AES_BLOCK_BYTES) {
        return data.subarray(AES_BLOCK_BYTES);
      }
      return decryptData(kind, data, objectNumber, generation);
    },
  };
}

function isMetadataDictionary(
  dictionary: PdfDictionary,
  resolve: (object: PdfObject) => PdfObject,
): boolean {
  const type = resolve(dictionary.entries.get('Type') ?? null);
  return (
    typeof type === 'object' && type !== null && type.kind === 'name' && type.value === 'Metadata'
  );
}

function streamCryptFilterName(
  dictionary: PdfDictionary,
  resolve: (object: PdfObject) => PdfObject,
): string | undefined {
  const rawFilter = dictionary.entries.get('Filter');
  if (rawFilter === undefined) return undefined;
  const filter = resolve(rawFilter);
  const filters = filterItems(filter);
  if (filters === undefined) return undefined;
  if (filters.length > MAX_FILTERS) {
    throw new PdfUnrecoverableError('Tope de filtros por stream superado');
  }
  let cryptIndex = -1;
  for (let index = 0; index < filters.length; index += 1) {
    const item = resolve(filters[index] ?? null);
    if (
      typeof item === 'object' &&
      item !== null &&
      item.kind === 'name' &&
      item.value === 'Crypt'
    ) {
      if (cryptIndex !== -1) throw new PdfError('El stream tiene más de un filtro /Crypt');
      if (index !== 0) throw new PdfError('El filtro /Crypt debe ser el primero del stream');
      cryptIndex = index;
    }
  }
  if (cryptIndex === -1) return undefined;
  const rawParameters = dictionary.entries.get('DecodeParms');
  if (rawParameters === undefined) return 'Identity';
  const parameters = resolve(rawParameters);
  let cryptParameters: PdfObject | null = null;
  if (parameters === null) {
    cryptParameters = null;
  } else if (typeof parameters === 'object' && parameters.kind === 'dictionary') {
    if (filters.length !== 1) throw new PdfError('Se esperaba un array en /DecodeParms');
    cryptParameters = parameters;
  } else if (typeof parameters === 'object' && parameters.kind === 'array') {
    if (parameters.items.length !== filters.length) {
      throw new PdfError('/DecodeParms debe tener una entrada por filtro');
    }
    cryptParameters = resolve(parameters.items[cryptIndex] ?? null);
  } else {
    throw new PdfError('Se esperaba un diccionario o null en /DecodeParms');
  }
  if (cryptParameters === null) return 'Identity';
  if (typeof cryptParameters !== 'object' || cryptParameters.kind !== 'dictionary') {
    throw new PdfError('Se esperaba un diccionario en /DecodeParms de /Crypt');
  }
  const rawName = cryptParameters.entries.get('Name');
  if (rawName === undefined) return 'Identity';
  const name = resolve(rawName);
  if (name === null) return 'Identity';
  if (typeof name !== 'object' || name.kind !== 'name') {
    throw new PdfError('Se esperaba un nombre en /Name del filtro /Crypt');
  }
  return name.value;
}

function filterItems(filter: PdfObject): readonly PdfObject[] | undefined {
  if (filter === null) return undefined;
  if (typeof filter !== 'object') return undefined;
  if (filter.kind === 'name') return [filter];
  if (filter.kind === 'array') return filter.items;
  return undefined;
}
