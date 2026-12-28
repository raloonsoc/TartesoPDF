import { PdfError, PdfUnrecoverableError } from './pdf-error.ts';

export type XrefEntry =
  | { kind: 'free' }
  | { kind: 'offset'; offset: number; generation: number }
  | { kind: 'compressed'; streamNumber: number; index: number };

export type XrefLookup = {
  get(number: number): XrefEntry | undefined;
  values(): Iterable<XrefEntry>;
};

export const MAX_OBJECT_NUMBER = 8_388_607;
const MAX_XREF_ENTRIES = 16_777_216;
const ENTRIES_PER_CLOCK_CHECK = 4096;
const MAX_XREF_DECODED_BYTES = 512 * 1024 * 1024;

export class XrefEntryBudget {
  private remaining = MAX_XREF_ENTRIES;

  constructor(
    private decodedBytes = MAX_XREF_DECODED_BYTES,
    readonly checkDeadline: () => void = () => {},
  ) {}

  visit(position: number): void {
    if (position % ENTRIES_PER_CLOCK_CHECK === 0) this.checkDeadline();
  }

  get remainingDecodedBytes(): number {
    return this.decodedBytes;
  }

  chargeDecodedBytes(length: number): void {
    if (length > this.decodedBytes) {
      throw new PdfUnrecoverableError('Tope de bytes de streams xref superado');
    }
    this.decodedBytes -= length;
  }

  reserve(start: number, count: number, size = MAX_OBJECT_NUMBER + 1): void {
    if (count > Math.min(size, MAX_OBJECT_NUMBER + 1) - start) {
      throw new PdfError('Subsección xref fuera del intervalo de números de objeto');
    }
    if (count > this.remaining) throw new PdfUnrecoverableError('Tope de entradas xref superado');
    this.remaining -= count;
  }
}
