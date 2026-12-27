import { PdfUnrecoverableError } from './pdf-error.ts';
import { MAX_OBJECT_NUMBER, type XrefEntry } from './xref-section.ts';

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
    const page = this.pageFor(number);
    const slot = number % PAGE_ENTRIES;
    if (entry.kind === 'free') {
      page.kinds[slot] = FREE;
      return;
    }
    const isOffset = entry.kind === 'offset';
    page.kinds[slot] = isOffset ? OFFSET : COMPRESSED;
    page.first[slot] = isOffset ? entry.offset : entry.streamNumber;
    page.second[slot] = isOffset ? entry.generation : entry.index;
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

  *values(): Generator<XrefEntry> {
    for (const [, entry] of this.entries()) yield entry;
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
