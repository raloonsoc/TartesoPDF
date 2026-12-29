import { PdfUnrecoverableError } from './pdf-error.ts';
import { MAX_OBJECT_NUMBER, type XrefEntry } from './xref-section.ts';

export type XrefLookup = XrefEntries | ReadonlyMap<number, XrefEntry>;

const PAGE_ENTRIES = 256;

const ABSENT = 0;
const FREE = 1;
const OFFSET = 2;
const COMPRESSED = 3;

type EntryPage = {
  readonly kinds: Uint8Array;
  readonly first: Float64Array;
  readonly second: Float64Array;
};

export class XrefEntries {
  private readonly pages: (EntryPage | undefined)[] = [];

  get(number: number): XrefEntry | undefined {
    const page = this.pages[Math.floor(number / PAGE_ENTRIES)];
    if (page === undefined) return undefined;
    const slot = number % PAGE_ENTRIES;
    const kind = page.kinds[slot];
    if (kind === undefined || kind === ABSENT) return undefined;
    if (kind === FREE) return { kind: 'free' };
    const first = page.first[slot] ?? 0;
    const second = page.second[slot] ?? 0;
    if (kind === OFFSET) return { kind: 'offset', offset: first, generation: second };
    return { kind: 'compressed', streamNumber: first, index: second };
  }

  has(number: number): boolean {
    const page = this.pages[Math.floor(number / PAGE_ENTRIES)];
    return (page?.kinds[number % PAGE_ENTRIES] ?? ABSENT) !== ABSENT;
  }

  set(number: number, entry: XrefEntry): void {
    if (entry.kind === 'free') this.setFree(number);
    else if (entry.kind === 'offset') this.setOffset(number, entry.offset, entry.generation);
    else this.setCompressed(number, entry.streamNumber, entry.index);
  }

  setFree(number: number): void {
    this.pageFor(number).kinds[number % PAGE_ENTRIES] = FREE;
  }

  setOffset(number: number, offset: number, generation: number): void {
    this.write(number, OFFSET, offset, generation);
  }

  setCompressed(number: number, streamNumber: number, index: number): void {
    this.write(number, COMPRESSED, streamNumber, index);
  }

  offsets(): Float64Array {
    let count = 0;
    for (const page of this.pages) {
      if (page !== undefined) count += countKind(page.kinds, OFFSET);
    }
    const offsets = new Float64Array(count);
    let index = 0;
    for (const page of this.pages) {
      if (page === undefined) continue;
      const { kinds, first } = page;
      for (let slot = 0; slot < PAGE_ENTRIES; slot += 1) {
        if (kinds[slot] === OFFSET) offsets[index++] = first[slot] ?? 0;
      }
    }
    return offsets;
  }

  *entries(): Generator<[number, XrefEntry]> {
    for (const [index, page] of this.pages.entries()) {
      if (page === undefined) continue;
      for (let slot = 0; slot < PAGE_ENTRIES; slot += 1) {
        if (page.kinds[slot] === ABSENT) continue;
        const number = index * PAGE_ENTRIES + slot;
        const entry = this.get(number);
        if (entry !== undefined) yield [number, entry];
      }
    }
  }

  private write(number: number, kind: number, first: number, second: number): void {
    const page = this.pageFor(number);
    const slot = number % PAGE_ENTRIES;
    page.kinds[slot] = kind;
    page.first[slot] = first;
    page.second[slot] = second;
  }

  private pageFor(number: number): EntryPage {
    if (!Number.isInteger(number) || number < 0 || number > MAX_OBJECT_NUMBER) {
      throw new PdfUnrecoverableError('Número de objeto xref fuera de intervalo');
    }
    const index = Math.floor(number / PAGE_ENTRIES);
    const known = this.pages[index];
    if (known !== undefined) return known;
    const page = {
      kinds: new Uint8Array(PAGE_ENTRIES),
      first: new Float64Array(PAGE_ENTRIES),
      second: new Float64Array(PAGE_ENTRIES),
    };
    this.pages[index] = page;
    return page;
  }
}

export function sortedOffsets(entries: XrefLookup): Float64Array {
  return (entries instanceof XrefEntries ? entries.offsets() : listOffsets(entries)).sort();
}

function listOffsets(entries: ReadonlyMap<number, XrefEntry>): Float64Array {
  const offsets: number[] = [];
  for (const entry of entries.values()) {
    if (entry.kind === 'offset') offsets.push(entry.offset);
  }
  return Float64Array.from(offsets);
}

function countKind(kinds: Uint8Array, wanted: number): number {
  let count = 0;
  for (let slot = 0; slot < kinds.length; slot += 1) {
    if (kinds[slot] === wanted) count += 1;
  }
  return count;
}
