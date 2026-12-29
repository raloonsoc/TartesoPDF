import type { FileBytes } from './file-bytes.ts';
import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import type { PdfDictionary } from './objects.ts';
import { PdfError } from './pdf-error.ts';
import { XrefEntries } from './xref-entries.ts';
import type { XrefEntryBudget } from './xref-section.ts';

const MAX_OBJECT_HEADER_BYTES = 64;
const MAX_PROBED_ROWS = 16;

export type XrefSection = {
  entries: XrefEntries;
  trailer: PdfDictionary;
};

export function readXrefTable(file: FileBytes, lexer: Lexer, budget: XrefEntryBudget): XrefSection {
  const entries = new XrefEntries();
  let isFirst = true;
  while (!lexer.consumeKeyword('trailer')) {
    const declared = readInteger(lexer);
    const count = readInteger(lexer);
    budget.reserve(declared, count);
    const misnumbered = isFirst && declared === 1 && isOneTooHigh(file, lexer, declared, count);
    const start = misnumbered ? declared - 1 : declared;
    isFirst = false;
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

function isOneTooHigh(file: FileBytes, lexer: Lexer, declared: number, count: number): boolean {
  const { position } = lexer;
  let found = false;
  for (let row = 0; row < Math.min(count, MAX_PROBED_ROWS); row += 1) {
    const offset = lexer.tryReadUnsignedInteger();
    const generation = lexer.tryReadUnsignedInteger();
    if (offset === undefined || generation === undefined) break;
    if (lexer.consumeKeyword('f')) continue;
    if (!lexer.consumeKeyword('n')) break;
    found = writtenNumber(file, offset) === declared + row - 1;
    if (!found) break;
  }
  lexer.rewind(position);
  return found;
}

function writtenNumber(file: FileBytes, offset: number): number | undefined {
  if (offset >= file.length) return undefined;
  const end = offset + MAX_OBJECT_HEADER_BYTES;
  const header = new Lexer(file.upTo(offset, end).subarray(offset, end));
  const number = header.tryReadUnsignedInteger();
  const generation = header.tryReadUnsignedInteger();
  return generation !== undefined && header.consumeKeyword('obj') ? number : undefined;
}

function readInteger(lexer: Lexer): number {
  const value = lexer.tryReadUnsignedInteger();
  if (value === undefined || !Number.isSafeInteger(value)) {
    throw new PdfError('Se esperaba un entero no negativo en la tabla xref', lexer.position);
  }
  return value;
}
