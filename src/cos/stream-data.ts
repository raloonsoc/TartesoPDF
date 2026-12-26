import { isWhitespace, Lexer } from './lexer.ts';
import type { PdfObject, PdfStream } from './objects.ts';
import { PdfError } from './pdf-error.ts';

export const MAX_DECODED_STREAM_BYTES = 256 * 1024 * 1024;

export function readStreamData(
  bytes: Uint8Array,
  stream: PdfStream,
  length: PdfObject | undefined,
): Uint8Array {
  const { dataStart } = stream;
  if (
    typeof length !== 'number' ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > bytes.length - dataStart
  ) {
    throw new PdfError('Longitud de stream inválida', dataStart);
  }
  const end = dataStart + length;
  let marker = end;
  for (let byte = bytes[marker]; byte !== undefined && isWhitespace(byte); byte = bytes[marker]) {
    marker += 1;
  }
  const lexer = new Lexer(bytes, marker);
  if (!lexer.consumeKeywordAtPosition('endstream')) {
    throw new PdfError('Se esperaba endstream tras los bytes declarados en /Length', end);
  }
  if (!lexer.consumeKeyword('endobj')) {
    throw new PdfError('Se esperaba endobj después de endstream', lexer.position);
  }
  return bytes.subarray(dataStart, end);
}
