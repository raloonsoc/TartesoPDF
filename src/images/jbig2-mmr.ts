import { type Bitmap, createBitmap } from './bitmap.ts';
import { decodeCcitt } from './ccitt.ts';
import { ImageError } from './image-error.ts';
import { MAX_BITMAP_PIXELS, MAX_BITMAP_WIDTH } from './image-limits.ts';
import { type Budget, reserveWork } from './jbig2-budget.ts';

export type MmrBitmap = Bitmap & { readonly bytesRead: number };

export function decodeMmr(
  data: Uint8Array,
  width: number,
  height: number,
  budget: Budget,
): MmrBitmap {
  if (width === 0 || height === 0) return { ...createBitmap(width, height), bytesRead: 0 };
  reserveWork(budget, width * height);
  let charged = 0;
  const chargeRow = (units: number): void => {
    charged += units;
    budget.chargeWork?.(units);
  };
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
    chargeRow,
    { maxColumns: MAX_BITMAP_WIDTH, maxPixels: MAX_BITMAP_PIXELS },
  );
  budget.chargeWork?.(Math.max(0, width * height - charged));
  if (image.problem !== undefined)
    throw new ImageError(`JBIG2: datos MMR no válidos. ${image.problem}`);
  return { ...image.bitmap, bytesRead: image.bytesRead };
}
