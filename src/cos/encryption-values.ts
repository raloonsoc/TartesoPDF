import type { EncryptionResolver } from './encryption-references.ts';
import type { PdfDictionary, PdfName, PdfObject } from './objects.ts';
import { PdfError } from './pdf-error.ts';

export function resolveEntry(
  dictionary: PdfDictionary,
  key: string,
  resolve: EncryptionResolver,
): PdfObject | undefined {
  const value = dictionary.entries.get(key);
  return value === undefined ? undefined : resolve(value);
}

export function readTrailerId(trailer: PdfDictionary): Uint8Array {
  const value = trailer.entries.get('ID');
  if (value === undefined) throw new PdfError('Falta /ID en el tráiler de un documento cifrado');
  if (typeof value !== 'object' || value === null || value.kind !== 'array') {
    throw new PdfError('/ID inválido en el tráiler de un documento cifrado');
  }
  const items = value.items;
  if (items.length === 0) throw new PdfError('/ID vacío en el tráiler de un documento cifrado');
  let first: Uint8Array | undefined;
  for (const item of items) {
    if (typeof item !== 'object' || item === null || item.kind !== 'string') {
      throw new PdfError('/ID inválido en el tráiler de un documento cifrado');
    }
    if (first === undefined) first = new Uint8Array(item.bytes);
  }
  if (first === undefined) throw new PdfError('/ID vacío en el tráiler de un documento cifrado');
  return first;
}

export function requireName(
  dictionary: PdfDictionary,
  key: string,
  context: string,
  resolve: EncryptionResolver,
): string {
  const value = resolveEntry(dictionary, key, resolve);
  if (value === undefined) throw new PdfError(`Falta /${key} en ${context}`);
  return asName(value, `/${key} de ${context}`).value;
}

export function requireInteger(
  dictionary: PdfDictionary,
  key: string,
  context: string,
  resolve: EncryptionResolver,
): number {
  const value = resolveEntry(dictionary, key, resolve);
  if (value === undefined) throw new PdfError(`Falta /${key} en ${context}`);
  return integerValue(value, key, context);
}

export function optionalInteger(
  dictionary: PdfDictionary,
  key: string,
  context: string,
  resolve: EncryptionResolver,
): number | undefined {
  const value = resolveEntry(dictionary, key, resolve);
  if (value === undefined) return undefined;
  return integerValue(value, key, context);
}

function integerValue(value: PdfObject, key: string, context: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new PdfError(`Se esperaba un entero en /${key} de ${context}`);
  }
  return value;
}

export function requireString(
  dictionary: PdfDictionary,
  key: string,
  length: number,
  resolve: EncryptionResolver,
): Uint8Array {
  const value = resolveEntry(dictionary, key, resolve);
  if (value === undefined) throw new PdfError(`Falta /${key} en el diccionario de cifrado`);
  return stringValue(value, key, length);
}

function stringValue(value: PdfObject, key: string, length: number): Uint8Array {
  if (typeof value !== 'object' || value === null || value.kind !== 'string') {
    throw new PdfError(`Se esperaba una cadena en /${key} del diccionario de cifrado`);
  }
  if (value.bytes.length !== length) {
    throw new PdfError(`Longitud inválida en /${key} del diccionario de cifrado`);
  }
  return new Uint8Array(value.bytes);
}

export function asName(value: PdfObject, context: string): PdfName {
  if (typeof value !== 'object' || value === null || value.kind !== 'name') {
    throw new PdfError(`Se esperaba un nombre en ${context}`);
  }
  return value;
}

export function asDictionary(value: PdfObject, context: string): PdfDictionary {
  if (typeof value !== 'object' || value === null || value.kind !== 'dictionary') {
    throw new PdfError(`Se esperaba un diccionario en ${context}`);
  }
  return value;
}
