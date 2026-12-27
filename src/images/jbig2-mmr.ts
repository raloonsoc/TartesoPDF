import { type Bitmap, createBitmap } from './bitmap.ts';
import { decodeCcitt } from './ccitt.ts';
import { type CodingLines, codingLineBytes, createCodingLines } from './ccitt-rows.ts';
import { ImageError } from './image-error.ts';
import { MAX_BITMAP_PIXELS, MAX_BITMAP_WIDTH } from './image-limits.ts';
import { type Budget, reserveWork, spendMemory } from './jbig2-budget.ts';

export type MmrBitmap = Bitmap & { readonly bytesRead: number };

export function decodeMmr(
  data: Uint8Array,
  width: number,
  height: number,
  budget: Budget,
): MmrBitmap {
  if (width === 0 || height === 0) return { ...createBitmap(width, height), bytesRead: 0 };
  reserveWork(budget, width * height);
  const lines = workingLines(budget, width);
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
    },
    height,
    chargeRow,
    { maxColumns: MAX_BITMAP_WIDTH, maxPixels: MAX_BITMAP_PIXELS },
    lines,
  );
  budget.chargeWork?.(Math.max(0, width * height - charged));
  if (image.problem !== undefined)
    throw new ImageError(`JBIG2: datos MMR no válidos. ${image.problem}`);
  return { ...image.bitmap, bytesRead: image.bytesRead };
}

function workingLines(budget: Budget, width: number): CodingLines {
  const current = budget.mmrLines;
  const owned = current?.current.changes.byteLength ?? 0;
  if (current !== undefined && owned >= codingLineBytes(width)) return current;
  const capacity = 2 ** Math.ceil(Math.log2(width));
  spendMemory(budget, 2 * (codingLineBytes(capacity) - owned));
  budget.mmrLines = createCodingLines(capacity);
  return budget.mmrLines;
}
