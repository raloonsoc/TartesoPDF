import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import type { PdfObject } from './objects.ts';
import { PdfError } from './pdf-error.ts';
import { MAX_OBJECT_NUMBER } from './xref-section.ts';

type ObjectRange = { start: number; end: number };

export type ObjectStream = {
  bytes: Uint8Array;
  ranges: ReadonlyMap<number, ObjectRange>;
};

const MIN_BYTES_PER_HEADER_PAIR = 4;

export function readObjectStream(
  bytes: Uint8Array,
  count: PdfObject,
  first: PdfObject,
): ObjectStream {
  if (
    typeof first !== 'number' ||
    !Number.isSafeInteger(first) ||
    first < 0 ||
    first > bytes.length
  ) {
    throw new PdfError('/First de stream de objetos fuera de rango');
  }
  if (
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > MAX_OBJECT_NUMBER ||
    count > Math.floor((first + 1) / MIN_BYTES_PER_HEADER_PAIR) ||
    count > bytes.length - first
  ) {
    throw new PdfError('/N de stream de objetos fuera de rango');
  }

  const lexer = new Lexer(bytes.subarray(0, first));
  const ranges = new Map<number, ObjectRange>();
  let previous: ObjectRange | undefined;
  for (let index = 0; index < count; index += 1) {
    const number = lexer.tryReadUnsignedInteger();
    const offset = lexer.tryReadUnsignedInteger();
    if (number === undefined || number < 1 || number > MAX_OBJECT_NUMBER || ranges.has(number)) {
      throw new PdfError('Número de objeto inválido en la cabecera del stream de objetos');
    }
    if (
      offset === undefined ||
      offset >= bytes.length - first ||
      (previous !== undefined && first + offset <= previous.start)
    ) {
      throw new PdfError('Desplazamiento inválido en la cabecera del stream de objetos');
    }
    const start = first + offset;
    if (previous !== undefined) previous.end = start;
    previous = { start, end: bytes.length };
    ranges.set(number, previous);
  }
  if (lexer.nextToken().kind !== 'end') {
    throw new PdfError('Sobran datos en la cabecera del stream de objetos');
  }
  return { bytes, ranges };
}

export function readCompressedObject(stream: ObjectStream, number: number): PdfObject {
  const range = stream.ranges.get(number);
  if (range === undefined) throw new PdfError(`Falta el objeto ${number} en el stream de objetos`);
  const lexer = new Lexer(stream.bytes.subarray(range.start, range.end));
  const object = new ObjectParser(lexer).parseObject();
  if (lexer.nextToken().kind !== 'end') {
    throw new PdfError(`Contenido inválido en el objeto comprimido ${number}`);
  }
  return object;
}
