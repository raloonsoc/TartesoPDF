import type { CosDocument } from '../cos/document.ts';
import type { PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { decodeCcittSamples } from '../images/ccitt.ts';

type ImageData =
  | { readonly kind: 'dct'; readonly data: Uint8Array; readonly colorTransform: 0 | 1 | undefined }
  | { readonly kind: 'decoded'; readonly data: Uint8Array; readonly problem: string | undefined };

export function readImageData(
  document: CosDocument,
  stream: PdfStream,
  width: number,
  height: number,
): ImageData {
  const image = document.readImageStream(stream);
  if (image.kind === 'dct') return image;
  if (image.kind === 'decoded') return { kind: 'decoded', data: image.data, problem: undefined };
  if (image.kind === 'jbig2') throw new PdfError('JBIG2Decode todavía no se admite');
  const byteLength = Math.ceil(width / 8) * height;
  return { kind: 'decoded', ...decodeCcittSamples(image.data, image.parameters, byteLength) };
}
