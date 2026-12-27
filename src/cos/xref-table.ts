import type { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import type { PdfDictionary } from './objects.ts';
import { PdfError } from './pdf-error.ts';
import { XrefEntries } from './xref-entries.ts';
import type { XrefEntryBudget } from './xref-section.ts';

const HEAD_GENERATION = 65_535;

export type XrefSection = {
  entries: XrefEntries;
  trailer: PdfDictionary;
};

export function readXrefTable(lexer: Lexer, budget: XrefEntryBudget): XrefSection {
  const entries = new XrefEntries();
  let isFirst = true;
  let shiftedRows = 0;
  while (!lexer.consumeKeyword('trailer')) {
    const start = readInteger(lexer);
    const count = readInteger(lexer);
    if (isFirst && start === 1 && startsWithHeadOfFreeList(lexer)) shiftedRows = count;
    isFirst = false;
    budget.reserve(start, count);
    for (let number = start; number < start + count; number += 1) {
      budget.visit(number);
      const offset = readInteger(lexer);
      const generation = readInteger(lexer);
      if (lexer.consumeKeyword('n')) entries.set(number, { kind: 'offset', offset, generation });
      else if (lexer.consumeKeyword('f')) entries.set(number, { kind: 'free' });
      else throw new PdfError('Se esperaba n o f en la tabla xref', lexer.position);
    }
  }

  const trailer = new ObjectParser(lexer).parseObject();
  if (typeof trailer !== 'object' || trailer === null || trailer.kind !== 'dictionary') {
    throw new PdfError('Se esperaba el diccionario del tráiler', lexer.position);
  }
  const isUpdate = trailer.entries.has('Prev') || trailer.entries.has('XRefStm');
  if (shiftedRows === 0 || isUpdate) return { entries, trailer };
  return { entries: renumberFromZero(entries, shiftedRows, budget), trailer };
}

function renumberFromZero(
  entries: XrefEntries,
  rows: number,
  budget: XrefEntryBudget,
): XrefEntries {
  const renumbered = new XrefEntries();
  for (const [number, entry] of entries.entries()) {
    budget.visit(number);
    renumbered.set(number <= rows ? number - 1 : number, entry);
  }
  return renumbered;
}

function startsWithHeadOfFreeList(lexer: Lexer): boolean {
  const { position } = lexer;
  const offset = lexer.tryReadUnsignedInteger();
  const generation = lexer.tryReadUnsignedInteger();
  const found = offset === 0 && generation === HEAD_GENERATION && lexer.consumeKeyword('f');
  lexer.position = position;
  return found;
}

function readInteger(lexer: Lexer): number {
  const value = lexer.tryReadUnsignedInteger();
  if (value === undefined || !Number.isSafeInteger(value)) {
    throw new PdfError('Se esperaba un entero no negativo en la tabla xref', lexer.position);
  }
  return value;
}
