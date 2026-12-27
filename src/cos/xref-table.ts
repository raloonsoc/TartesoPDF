import type { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import type { PdfDictionary } from './objects.ts';
import { PdfError } from './pdf-error.ts';
import { XrefEntries } from './xref-entries.ts';
import type { XrefEntryBudget } from './xref-section.ts';

export type XrefSection = {
  entries: XrefEntries;
  trailer: PdfDictionary;
};

export function readXrefTable(lexer: Lexer, budget: XrefEntryBudget): XrefSection {
  const entries = new XrefEntries();
  while (!lexer.consumeKeyword('trailer')) {
    const start = readInteger(lexer);
    const count = readInteger(lexer);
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
  return { entries, trailer };
}

function readInteger(lexer: Lexer): number {
  const value = lexer.tryReadUnsignedInteger();
  if (value === undefined || !Number.isSafeInteger(value)) {
    throw new PdfError('Se esperaba un entero no negativo en la tabla xref', lexer.position);
  }
  return value;
}
