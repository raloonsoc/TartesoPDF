import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';

export const MAX_FUNCTION_INPUTS = 32;
export const MAX_FUNCTION_OUTPUTS = 32;

export function readRequiredDomain(
  document: CosDocument,
  dictionary: PdfDictionary,
  inputCount: number,
  what: string,
): Float64Array {
  const entry = dictionary.entries.get('Domain');
  if (entry === undefined) throw new PdfError(`Falta /Domain en la ${what}`);
  return readDomainEntry(document, entry, inputCount, what);
}

function readDomainEntry(
  document: CosDocument,
  entry: PdfObject,
  inputCount: number,
  what: string,
): Float64Array {
  const numbers = readFixedNumbers(document, entry, inputCount * 2, `/Domain de la ${what}`);
  const domain = new Float64Array(numbers.length);
  for (let index = 0; index < inputCount; index++) {
    const low = numbers[2 * index] ?? 0;
    const high = numbers[2 * index + 1] ?? 0;
    if (!(high >= low)) {
      throw new PdfError(`Intervalo inválido en /Domain de la ${what}`);
    }
    domain[2 * index] = low;
    domain[2 * index + 1] = high;
  }
  return domain;
}

export function readDomain(
  document: CosDocument,
  dictionary: PdfDictionary,
  maxInputs: number,
  what: string,
): Float64Array {
  const entry = dictionary.entries.get('Domain');
  if (entry === undefined) throw new PdfError(`Falta /Domain en la ${what}`);
  const inputCount = readNumbersArray(document, entry, `/Domain de la ${what}`).length / 2;
  if (!Number.isInteger(inputCount) || inputCount < 1 || inputCount > maxInputs) {
    throw new PdfError(`/Domain de la ${what} tiene una longitud inválida`);
  }
  return readDomainEntry(document, entry, inputCount, what);
}

export function readRequiredRange(
  document: CosDocument,
  dictionary: PdfDictionary,
  what: string,
): Float64Array {
  const entry = dictionary.entries.get('Range');
  if (entry === undefined) throw new PdfError(`Falta /Range en la ${what}`);
  const numbers = readNumbersArray(document, entry, `/Range de la ${what}`);
  if (numbers.length === 0 || numbers.length % 2 !== 0) {
    throw new PdfError(`/Range de la ${what} tiene una longitud inválida`);
  }
  return Float64Array.from(numbers);
}

export function readRange(
  document: CosDocument,
  dictionary: PdfDictionary,
  outputCount: number,
  what: string,
): Float64Array | undefined {
  const entry = dictionary.entries.get('Range');
  if (entry === undefined) return undefined;
  const numbers = readNumbersArray(document, entry, `/Range de la ${what}`);
  if (numbers.length !== outputCount * 2) {
    throw new PdfError(`/Range de la ${what} no coincide con sus resultados`);
  }
  return Float64Array.from(numbers);
}

export function readOptionalNumberArray(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  what: string,
): number[] | undefined {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) return undefined;
  return readNumbersArray(document, entry, `/${key} de la ${what}`);
}

export function readFixedNumbers(
  document: CosDocument,
  object: PdfObject,
  expected: number,
  what: string,
): number[] {
  const numbers = readNumbersArray(document, object, what);
  if (numbers.length !== expected) {
    throw new PdfError(`${what} debe tener ${expected} números`);
  }
  return numbers;
}

export function readNumbersArray(document: CosDocument, object: PdfObject, what: string): number[] {
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError(`${what} no es un array`);
  }
  const numbers: number[] = [];
  for (const item of value.items) {
    const number = document.resolve(item);
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      throw new PdfError(`${what} contiene un valor no finito`);
    }
    numbers.push(number);
  }
  return numbers;
}

export function readOptionalNumber(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  what: string,
): number | undefined {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) return undefined;
  return requireNumber(document, dictionary, key, what);
}

export function requireNumber(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  what: string,
): number {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) throw new PdfError(`Falta /${key} en la ${what}`);
  const value = document.resolve(entry);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PdfError(`/${key} de la ${what} no es un número finito`);
  }
  return value;
}

export function clampRange(
  outputs: Float64Array,
  offset: number,
  count: number,
  range: Float64Array,
): void {
  for (let index = 0; index < count; index++) {
    const low = range[2 * index] ?? 0;
    const high = range[2 * index + 1] ?? 1;
    const value = outputs[offset + index] ?? 0;
    outputs[offset + index] = clamp(value, Math.min(low, high), Math.max(low, high));
  }
}

export function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

export function readBits(bytes: Uint8Array, bitPosition: number, bits: number): number {
  const bytePosition = bitPosition >> 3;
  if (bits === 8) return bytes[bytePosition] ?? 0;
  if (bits === 16) {
    return ((bytes[bytePosition] ?? 0) << 8) | (bytes[bytePosition + 1] ?? 0);
  }
  if (bits === 24) {
    return (
      ((bytes[bytePosition] ?? 0) << 16) |
      ((bytes[bytePosition + 1] ?? 0) << 8) |
      (bytes[bytePosition + 2] ?? 0)
    );
  }
  if (bits === 32) {
    return (
      (bytes[bytePosition] ?? 0) * 0x1000000 +
      ((bytes[bytePosition + 1] ?? 0) << 16) +
      ((bytes[bytePosition + 2] ?? 0) << 8) +
      (bytes[bytePosition + 3] ?? 0)
    );
  }
  let value = 0;
  for (let index = 0; index < bits; index++) {
    const position = bitPosition + index;
    const byte = bytes[position >> 3] ?? 0;
    const bit = (byte >> (7 - (position & 7))) & 1;
    value = value * 2 + bit;
  }
  return value;
}

export type CompileBudget = {
  instructions: number;
  bytes: number;
};

export function chargeBudget(
  budget: CompileBudget,
  kind: keyof CompileBudget,
  amount: number,
): void {
  if (amount > budget[kind]) {
    const name = kind === 'bytes' ? 'bytes' : 'instrucciones';
    throw new PdfError(`Las funciones superan el tope acumulado de ${name} de una compilación`);
  }
  budget[kind] -= amount;
}
