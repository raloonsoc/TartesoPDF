import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import type { PdfObject, PdfReference } from './objects.ts';
import { PdfError, PdfOffsetError } from './pdf-error.ts';
import type { XrefEntry } from './xref-section.ts';

const MAX_ENCRYPTION_REFERENCES = 64;
const MAX_ENCRYPTION_REFERENCE_CHAIN = 16;

export type EncryptionResolver = (object: PdfObject) => PdfObject;

export function readRawIndirectObject(
  bytes: Uint8Array,
  entries: ReadonlyMap<number, XrefEntry>,
  reference: PdfReference,
): PdfObject {
  const { objectNumber, generation } = reference;
  if (
    !Number.isSafeInteger(objectNumber) ||
    objectNumber < 1 ||
    !Number.isSafeInteger(generation) ||
    generation < 0
  ) {
    throw new PdfError('Referencia inválida en el diccionario de cifrado');
  }
  const entry = entries.get(objectNumber);
  if (entry === undefined || entry.kind !== 'offset' || entry.generation !== generation) {
    throw new PdfOffsetError(
      'Entrada xref inválida para una referencia del diccionario de cifrado',
    );
  }
  if (entry.offset < 0 || entry.offset >= bytes.length) {
    throw new PdfOffsetError('Referencia del diccionario de cifrado fuera del fichero');
  }
  let parsed: { objectNumber: number; generation: number; value: PdfObject };
  try {
    const lexer = new Lexer(bytes, entry.offset);
    parsed = new ObjectParser(lexer).parseIndirectObject('at-offset');
  } catch (error) {
    if (error instanceof PdfError) {
      throw new PdfOffsetError('Referencia del diccionario de cifrado inválida', undefined, {
        cause: error,
      });
    }
    throw error;
  }
  if (parsed.objectNumber !== objectNumber || parsed.generation !== generation) {
    throw new PdfOffsetError(
      'La referencia del diccionario de cifrado no coincide con su entrada xref',
    );
  }
  return parsed.value;
}

export function createEncryptionResolver(
  bytes: Uint8Array,
  entries: ReadonlyMap<number, XrefEntry>,
): EncryptionResolver {
  const cache = new Map<string, PdfObject>();
  let resolved = 0;
  return (object) => {
    let current = object;
    let depth = 0;
    const chain = new Set<string>();
    while (typeof current === 'object' && current !== null && current.kind === 'reference') {
      const key = `${current.objectNumber} ${current.generation}`;
      if (chain.has(key)) {
        throw new PdfError('Ciclo en las referencias del diccionario de cifrado');
      }
      chain.add(key);
      depth += 1;
      if (depth > MAX_ENCRYPTION_REFERENCE_CHAIN) {
        throw new PdfError('Tope de referencias encadenadas del diccionario de cifrado superado');
      }
      let value = cache.get(key);
      if (value === undefined) {
        if (resolved >= MAX_ENCRYPTION_REFERENCES) {
          throw new PdfError('Tope de referencias del diccionario de cifrado superado');
        }
        value = readRawIndirectObject(bytes, entries, current);
        cache.set(key, value);
        resolved += 1;
      }
      current = value;
    }
    return current;
  };
}
