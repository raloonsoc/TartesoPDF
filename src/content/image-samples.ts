import type { CosDocument } from '../cos/document.ts';
import type { PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { decodeCcittSamples } from '../images/ccitt.ts';
import { ImageError } from '../images/image-error.ts';
import { MAX_IMAGE_DIMENSION } from '../images/image-limits.ts';
import { decodeJbig2 } from '../images/jbig2.ts';

type ImageData =
  | { readonly kind: 'dct'; readonly data: Uint8Array; readonly colorTransform: 0 | 1 | undefined }
  | {
      readonly kind: 'decoded';
      readonly data: Uint8Array;
      readonly damaged: boolean;
      readonly problem: string | undefined;
    };

export function readImageData(
  document: CosDocument,
  stream: PdfStream,
  width: number,
  height: number,
): ImageData {
  const image = document.readImageStream(stream);
  if (image.kind === 'dct') return image;
  if (image.kind === 'jpx') throw new PdfError('JPXDecode no se admite en este objeto');
  const { damaged } = image;
  if (image.kind === 'decoded') {
    return { kind: 'decoded', data: image.data, damaged, problem: undefined };
  }
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    throw new ImageError(
      `CCITTFaxDecode y JBIG2Decode no admiten lados mayores que ${MAX_IMAGE_DIMENSION}: ${width} × ${height}`,
    );
  }
  const chargeWork = (units: number) => document.chargeWork(units);
  if (image.kind === 'jbig2') {
    const { data, globals } = image;
    const { bitmap, problem } = decodeJbig2(data, globals, width, height, chargeWork);
    const samples = bitmap.data;
    for (let index = 0; index < samples.length; index++) samples[index] = ~(samples[index] ?? 0);
    return { kind: 'decoded', data: samples, damaged, problem };
  }
  const byteLength = Math.ceil(width / 8) * height;
  return {
    kind: 'decoded',
    damaged,
    ...decodeCcittSamples(image.data, image.parameters, byteLength, chargeWork),
  };
}
