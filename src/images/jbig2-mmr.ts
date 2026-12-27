import { type Bitmap, createBitmap } from './bitmap.ts';
import { decodeCcitt } from './ccitt.ts';
import { ImageError } from './image-error.ts';
import { MAX_BITMAP_WIDTH } from './image-limits.ts';

export type MmrBitmap = Bitmap & { readonly bytesRead: number };

export function decodeMmr(data: Uint8Array, width: number, height: number): MmrBitmap {
  if (width === 0 || height === 0) return { ...createBitmap(width, height), bytesRead: 0 };
  const image = decodeCcitt(
    data,
    {
      k: -1,
      endOfLine: false,
      encodedByteAlign: false,
      columns: width,
      rows: 0,
      endOfBlock: true,
      blackIs1: false,
      damagedRowsBeforeError: 0,
    },
    height,
    undefined,
    MAX_BITMAP_WIDTH,
  );
  if (image.problem !== undefined)
    throw new ImageError(`JBIG2: datos MMR no válidos. ${image.problem}`);
  return { ...image.bitmap, bytesRead: image.bytesRead };
}
