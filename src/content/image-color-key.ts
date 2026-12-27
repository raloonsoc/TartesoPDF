import type { CosDocument } from '../cos/document.ts';
import type { PdfArray, PdfDictionary } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { softMaskEntry } from './image-mask.ts';

export type ColorKey = Float64Array;

export function findColorKey(
  document: CosDocument,
  dictionary: PdfDictionary,
): PdfArray | undefined {
  if (softMaskEntry(document, dictionary) !== undefined) return undefined;
  const value = document.resolve(dictionary.entries.get('Mask') ?? null);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') return undefined;
  return value;
}

export function readColorKey(
  document: CosDocument,
  array: PdfArray,
  components: number,
  bitsPerComponent: number,
  storedMax: number,
): ColorKey {
  if (array.items.length !== components * 2) {
    throw new PdfError('/Mask por rango de color debe tener dos entradas por componente');
  }
  const scale = storedMax / ((1 << bitsPerComponent) - 1);
  const bounds = new Float64Array(components * 2);
  for (let index = 0; index < bounds.length; index++) {
    const value = document.resolve(array.items[index] ?? null);
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new PdfError('/Mask por rango de color contiene un valor no numérico');
    }
    bounds[index] = Math.round(value * scale);
  }
  return bounds;
}

export function matchesColorKey(
  key: ColorKey,
  row: Uint8Array | Uint16Array,
  start: number,
): boolean {
  for (let index = 0; index * 2 < key.length; index++) {
    const sample = row[start + index] ?? 0;
    if (sample < (key[index * 2] ?? 0) || sample > (key[index * 2 + 1] ?? 0)) return false;
  }
  return true;
}
