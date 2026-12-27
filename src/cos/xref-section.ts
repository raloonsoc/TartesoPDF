import type { PdfDictionary } from './objects.ts';
import { PdfUnrecoverableError } from './pdf-error.ts';

export type XrefEntry =
  | { kind: 'free' }
  | { kind: 'offset'; offset: number; generation: number }
  | { kind: 'compressed'; streamNumber: number; index: number };

export type XrefSection = {
  entries: Map<number, XrefEntry>;
  trailer: PdfDictionary;
};

export const MAX_OBJECT_NUMBER = 8_388_607;
const MAX_XREF_ENTRIES = 16_777_216;

export class XrefEntryBudget {
  private remaining = MAX_XREF_ENTRIES;

  reserve(start: number, count: number, size = MAX_OBJECT_NUMBER + 1): void {
    if (start > MAX_OBJECT_NUMBER || count > size - start) {
      throw new PdfUnrecoverableError('Subsección xref fuera del intervalo de números de objeto');
    }
    if (count > this.remaining) throw new PdfUnrecoverableError('Tope de entradas xref superado');
    this.remaining -= count;
  }
}
