import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS } from '../images/image-limits.ts';

const DEFAULT_BITS_PER_COMPONENT = 8;
const DEFAULT_DECODE_LOW = 0;
const DEFAULT_DECODE_HIGH = 1;

export type ImageDimensions = {
  readonly width: number;
  readonly height: number;
};

export function readPositiveInteger(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
): number {
  const value = document.resolve(dictionary.entries.get(key) ?? null);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new PdfError(`Se esperaba un entero positivo en /${key}`);
  }
  return value;
}

export function readImageDimensions(
  document: CosDocument,
  dictionary: PdfDictionary,
  label: string,
): ImageDimensions {
  const width = readPositiveInteger(document, dictionary, 'Width');
  const height = readPositiveInteger(document, dictionary, 'Height');
  if (
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new PdfError(`${label}: dimensiones fuera de los límites: ${width} × ${height}`);
  }
  return { width, height };
}

export function readBitsPerComponent(document: CosDocument, dictionary: PdfDictionary): number {
  const entry = dictionary.entries.get('BitsPerComponent');
  if (entry === undefined) return DEFAULT_BITS_PER_COMPONENT;
  const value = document.resolve(entry);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 16) {
    throw new PdfError('Valor de /BitsPerComponent no admitido');
  }
  return value;
}

export function readDecodeArray(
  document: CosDocument,
  dictionary: PdfDictionary,
  components: number,
): number[] {
  const entry = dictionary.entries.get('Decode');
  if (entry === undefined) {
    const defaults: number[] = [];
    for (let index = 0; index < components; index++) {
      defaults.push(DEFAULT_DECODE_LOW, DEFAULT_DECODE_HIGH);
    }
    return defaults;
  }
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError('Se esperaba un array en /Decode');
  }
  if (value.items.length !== components * 2) {
    throw new PdfError('/Decode debe tener dos entradas por componente');
  }
  const decode: number[] = [];
  for (const item of value.items) {
    const number = document.resolve(item);
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      throw new PdfError('/Decode contiene un valor no numérico');
    }
    decode.push(number);
  }
  return decode;
}
