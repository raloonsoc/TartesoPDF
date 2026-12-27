import { isWhitespace, Lexer } from './lexer.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { PdfError, PdfUnrecoverableError } from './pdf-error.ts';
import { XrefEntries } from './xref-entries.ts';
import { type XrefEntry, XrefEntryBudget } from './xref-section.ts';
import { readXrefStream } from './xref-stream.ts';
import { readXrefTable } from './xref-table.ts';

const STARTXREF_SEARCH_BYTES = 1024;
const MAX_XREF_SECTIONS = 1024;

export function readXref(
  bytes: Uint8Array,
  checkDeadline: () => void = () => {},
): {
  entries: XrefEntries;
  trailer: PdfDictionary;
} {
  const visited = new Set<number>();
  let entries: XrefEntries | undefined;
  const budget = new XrefEntryBudget(undefined, checkDeadline);
  let offset: number | undefined = findStartXref(bytes);
  let trailer: PdfDictionary | undefined;
  let sectionCount = 0;

  while (offset !== undefined && !visited.has(offset)) {
    sectionCount = nextSection(sectionCount);
    visited.add(offset);
    const lexer = new Lexer(bytes, offset);
    const isTable = lexer.consumeKeywordAtPosition('xref');
    const section = isTable
      ? readXrefTable(bytes, lexer, budget)
      : readXrefStream(bytes, lexer, budget);
    trailer ??= section.trailer;
    const supplemental = isTable ? section.trailer.entries.get('XRefStm') : undefined;
    if (supplemental === undefined && entries === undefined) {
      entries = section.entries;
    } else if (supplemental === undefined) {
      entries ??= new XrefEntries();
      mergeEntries(entries, section.entries, budget);
    } else {
      entries ??= new XrefEntries();
      sectionCount = nextSection(sectionCount);
      const supplementOffset = readOffset(supplemental, bytes.length, '/XRefStm');
      const stream = readXrefStream(bytes, new Lexer(bytes, supplementOffset), budget);
      mergeEntries(entries, section.entries, budget, 'offset');
      mergeEntries(entries, stream.entries, budget);
      mergeEntries(entries, section.entries, budget, 'free');
    }
    const previous = section.trailer.entries.get('Prev');
    offset = previous === undefined ? undefined : readOffset(previous, bytes.length, '/Prev');
  }

  if (trailer === undefined || entries === undefined)
    throw new PdfError('Falta el tráiler del documento');
  return { entries, trailer };
}

function findStartXref(bytes: Uint8Array): number {
  const keyword = 'startxref';
  const start = Math.max(0, bytes.length - STARTXREF_SEARCH_BYTES);
  for (let offset = bytes.length - keyword.length; offset >= start; offset -= 1) {
    const previous = bytes[offset - 1];
    if (previous !== undefined && !isWhitespace(previous)) continue;
    const lexer = new Lexer(bytes, offset);
    if (!lexer.consumeKeywordAtPosition(keyword)) continue;
    return readOffset(lexer.tryReadUnsignedInteger(), bytes.length, keyword);
  }
  throw new PdfError('Falta startxref al final del fichero');
}

function readOffset(value: PdfObject | undefined, length: number, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= length) {
    throw new PdfError(`Desplazamiento inválido de ${name}`);
  }
  return value;
}

function nextSection(count: number): number {
  if (count >= MAX_XREF_SECTIONS)
    throw new PdfUnrecoverableError('Tope de secciones xref superado');
  return count + 1;
}

function mergeEntries(
  entries: XrefEntries,
  section: XrefEntries,
  budget: XrefEntryBudget,
  kind?: XrefEntry['kind'],
): void {
  let visited = 0;
  for (const [number, entry] of section.entries()) {
    budget.visit(visited);
    visited += 1;
    if ((kind === undefined || kind === entry.kind) && !entries.has(number)) {
      entries.set(number, entry);
    }
  }
}
