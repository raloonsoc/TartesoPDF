import type { PdfObject, PdfStream } from './objects.ts';
import { PdfError } from './pdf-error.ts';
import type { DecodedImageStream } from './stream-decoder.ts';

export type ImageStream =
  | Exclude<DecodedImageStream, { readonly kind: 'jbig2' }>
  | {
      readonly kind: 'jbig2';
      readonly data: Uint8Array;
      readonly globals: Uint8Array | undefined;
    };

type GlobalsReader = {
  resolve(object: PdfObject): PdfObject;
  readStream(stream: PdfStream): Uint8Array;
};

export function withGlobals(document: GlobalsReader, decoded: DecodedImageStream): ImageStream {
  if (decoded.kind !== 'jbig2') return decoded;
  const value = document.resolve(decoded.globals);
  if (value === null) return { ...decoded, globals: undefined };
  if (typeof value !== 'object' || value.kind !== 'stream') {
    throw new PdfError('/JBIG2Globals no es un stream');
  }
  return { ...decoded, globals: document.readStream(value) };
}
