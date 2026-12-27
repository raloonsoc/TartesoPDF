import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import type { PdfObject } from './objects.ts';
import { PdfError } from './pdf-error.ts';
import { MAX_OBJECT_NUMBER } from './xref-section.ts';

export type ObjectStream = {
  readonly bytes: Uint8Array;
  readonly numbers: Uint32Array;
  readonly starts: Uint32Array;
  readonly byNumber: Float64Array;
};

const MIN_BYTES_PER_HEADER_PAIR = 4;
const POSITIONS_PER_NUMBER = MAX_OBJECT_NUMBER + 1;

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
  const numbers = new Uint32Array(count);
  const starts = new Uint32Array(count);
  const byNumber = new Float64Array(count);
  let previous = -1;
  for (let index = 0; index < count; index += 1) {
    const number = lexer.tryReadUnsignedInteger();
    const offset = lexer.tryReadUnsignedInteger();
    if (number === undefined || number < 1 || number > MAX_OBJECT_NUMBER) {
      throw invalidNumber();
    }
    if (offset === undefined || offset >= bytes.length - first || first + offset <= previous) {
      throw new PdfError('Desplazamiento inválido en la cabecera del stream de objetos');
    }
    previous = first + offset;
    numbers[index] = number;
    starts[index] = previous;
    byNumber[index] = number * POSITIONS_PER_NUMBER + index;
  }
  if (lexer.nextToken().kind !== 'end') {
    throw new PdfError('Sobran datos en la cabecera del stream de objetos');
  }
  byNumber.sort();
  for (let index = 1; index < count; index += 1) {
    if (numberOf(byNumber[index - 1]) === numberOf(byNumber[index])) throw invalidNumber();
  }
  return { bytes, numbers, starts, byNumber };
}

export function readCompressedObject(
  stream: ObjectStream,
  number: number,
  expectedIndex: number,
): PdfObject {
  const index =
    stream.numbers[expectedIndex] === number ? expectedIndex : findIndex(stream, number);
  const start = stream.starts[index];
  if (start === undefined) throw new PdfError(`Falta el objeto ${number} en el stream de objetos`);
  const end = stream.starts[index + 1] ?? stream.bytes.length;
  const lexer = new Lexer(stream.bytes.subarray(start, end));
  const object = new ObjectParser(lexer).parseObject();
  let rest = lexer.nextToken();
  if (rest.kind === 'keyword' && rest.value === 'endobj') rest = lexer.nextToken();
  if (rest.kind !== 'end') {
    throw new PdfError(`Contenido inválido en el objeto comprimido ${number}`);
  }
  return object;
}

function findIndex(stream: ObjectStream, number: number): number {
  let low = 0;
  let high = stream.byNumber.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (numberOf(stream.byNumber[middle]) < number) low = middle + 1;
    else high = middle;
  }
  const key = stream.byNumber[low];
  return key !== undefined && numberOf(key) === number ? key % POSITIONS_PER_NUMBER : -1;
}

function numberOf(key: number | undefined): number {
  return Math.floor((key ?? 0) / POSITIONS_PER_NUMBER);
}

function invalidNumber(): PdfError {
  return new PdfError('Número de objeto inválido en la cabecera del stream de objetos');
}
