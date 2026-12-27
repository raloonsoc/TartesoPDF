import type { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import type { PdfObject } from './objects.ts';
import { PdfError } from './pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES, readStreamData } from './stream-data.ts';
import { decodeStream } from './stream-decoder.ts';
import { XrefEntries } from './xref-entries.ts';
import { MAX_OBJECT_NUMBER, type XrefEntryBudget } from './xref-section.ts';
import type { XrefSection } from './xref-table.ts';

const MAX_FIELD_BYTES = 8;
const BYTE_RADIX = 256;

export function readXrefStream(
  bytes: Uint8Array,
  lexer: Lexer,
  budget: XrefEntryBudget,
): XrefSection {
  const offset = lexer.position;
  const { value } = new ObjectParser(lexer).parseIndirectObject('at-offset');
  if (typeof value !== 'object' || value?.kind !== 'stream') {
    throw new PdfError('Se esperaba un stream xref', offset);
  }
  const trailer = value.dictionary;
  const type = trailer.entries.get('Type');
  if (typeof type !== 'object' || type?.kind !== 'name' || type.value !== 'XRef') {
    throw new PdfError('Se esperaba /Type /XRef', offset);
  }
  const size = readInteger(trailer.entries.get('Size'), '/Size', MAX_OBJECT_NUMBER + 1);
  if (size === 0) throw new PdfError('/Size debe ser mayor que cero', offset);

  const widths = trailer.entries.get('W');
  if (typeof widths !== 'object' || widths?.kind !== 'array' || widths.items.length !== 3) {
    throw new PdfError('Se esperaban tres anchuras en /W', offset);
  }
  const typeWidth = readInteger(widths.items[0], '/W', MAX_FIELD_BYTES);
  const firstWidth = readInteger(widths.items[1], '/W', MAX_FIELD_BYTES);
  const secondWidth = readInteger(widths.items[2], '/W', MAX_FIELD_BYTES);
  const rowBytes = typeWidth + firstWidth + secondWidth;
  if (rowBytes === 0) throw new PdfError('Las anchuras de /W suman cero', offset);

  const index = trailer.entries.get('Index');
  if (index !== undefined && (typeof index !== 'object' || index?.kind !== 'array')) {
    throw new PdfError('Se esperaba un array en /Index', offset);
  }
  const ranges = index?.items ?? [0, size];
  if (ranges.length % 2 !== 0) throw new PdfError('/Index debe contener pares de enteros', offset);

  const encoded = readStreamData(bytes, value, trailer.entries.get('Length'));
  const limit = Math.min(MAX_DECODED_STREAM_BYTES, budget.remainingDecodedBytes);
  const data = decodeStream(encoded, trailer, requireDirect, limit, false, {
    work: budget.checkDeadline,
  });
  budget.chargeDecodedBytes(data.length);
  let rows = 0;
  for (let range = 0; range < ranges.length; range += 2) {
    const start = readInteger(ranges[range], '/Index', MAX_OBJECT_NUMBER);
    const count = readInteger(ranges[range + 1], '/Index', size);
    budget.reserve(start, count, size);
    rows += count;
  }
  if (rows > Math.floor(data.length / rowBytes)) {
    throw new PdfError('El stream xref no contiene todas las entradas declaradas', offset);
  }

  const entries = new XrefEntries();
  let row = 0;
  for (let range = 0; range < ranges.length; range += 2) {
    const start = ranges[range];
    const count = ranges[range + 1];
    if (typeof start !== 'number' || typeof count !== 'number') {
      throw new PdfError('Intervalo inválido en /Index', offset);
    }
    for (let number = start; number < start + count; number += 1) {
      budget.visit(number);
      const kind = typeWidth === 0 ? 1 : readField(data, row, typeWidth);
      const first = readField(data, row + typeWidth, firstWidth);
      const second = readField(data, row + typeWidth + firstWidth, secondWidth);
      if (kind === 1) entries.set(number, { kind: 'offset', offset: first, generation: second });
      else if (kind === 2) {
        entries.set(number, { kind: 'compressed', streamNumber: first, index: second });
      } else entries.set(number, { kind: 'free' });
      row += rowBytes;
    }
  }
  return { entries, trailer };
}

function readInteger(value: PdfObject | undefined, field: string, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new PdfError(`Entero fuera de rango en ${field} del stream xref`);
  }
  return value;
}

function requireDirect(value: PdfObject): PdfObject {
  if (typeof value === 'object' && value?.kind === 'reference') {
    throw new PdfError('Se esperaba un valor directo en el stream xref');
  }
  return value;
}

function readField(bytes: Uint8Array, start: number, width: number): number {
  let value = 0;
  for (let offset = start; offset < start + width; offset += 1) {
    value = value * BYTE_RADIX + (bytes[offset] ?? 0);
  }
  if (!Number.isSafeInteger(value)) throw new PdfError('Campo numérico xref fuera de rango');
  return value;
}
