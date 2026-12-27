import type { ArithmeticDecoder } from './jbig2-arithmetic.ts';
import { type Bitmap, createBitmap, getPixel, setPixel } from './bitmap.ts';
import { type Budget, reserveWork } from './jbig2-budget.ts';
import type { AdaptivePixel } from './jbig2-generic.ts';

export type RefinementParameters = {
  readonly width: number;
  readonly height: number;
  readonly template: number;
  readonly typical: boolean;
  readonly adaptive: readonly AdaptivePixel[];
  readonly reference: Bitmap;
  readonly offsetX: number;
  readonly offsetY: number;
};

export const REFINEMENT_CONTEXTS = 1 << 13;

const NOMINAL: AdaptivePixel = { x: -1, y: -1 };
const TYPICAL_CONTEXT = [0x10, 0x08] as const;
const PREDICTION_COST = 4;

export function decodeRefinement(
  decoder: ArithmeticDecoder,
  contexts: Uint8Array,
  parameters: RefinementParameters,
  budget: Budget,
): Bitmap {
  const { width, height, template, reference, offsetX, offsetY } = parameters;
  const rowCost = width * PREDICTION_COST + 1;
  reserveWork(budget, rowCost * height);
  const bitmap = createBitmap(width, height);
  const coded = parameters.adaptive[0] ?? NOMINAL;
  const referenced = parameters.adaptive[1] ?? NOMINAL;
  let typical = 0;
  for (let y = 0; y < height; y++) {
    budget.chargeWork?.(rowCost);
    const rowY = y - offsetY;
    if (parameters.typical) {
      typical ^= decoder.decode(contexts, TYPICAL_CONTEXT[template === 0 ? 0 : 1]);
    }
    for (let x = 0; x < width; x++) {
      const columnX = x - offsetX;
      if (typical === 1) {
        const predicted = predict(reference, columnX, rowY);
        if (predicted !== undefined) {
          if (predicted === 1) setPixel(bitmap, x, y);
          continue;
        }
      }
      let context: number;
      if (template === 0) {
        context = getPixel(bitmap, x + coded.x, y + coded.y);
        context = (context << 1) | getPixel(bitmap, x, y - 1);
        context = (context << 1) | getPixel(bitmap, x + 1, y - 1);
        context = (context << 1) | getPixel(bitmap, x - 1, y);
        context = (context << 1) | getPixel(reference, columnX + referenced.x, rowY + referenced.y);
        context = (context << 1) | getPixel(reference, columnX, rowY - 1);
        context = (context << 1) | getPixel(reference, columnX + 1, rowY - 1);
        context = (context << 1) | getPixel(reference, columnX - 1, rowY);
        context = (context << 1) | getPixel(reference, columnX, rowY);
        context = (context << 1) | getPixel(reference, columnX + 1, rowY);
        context = (context << 1) | getPixel(reference, columnX - 1, rowY + 1);
        context = (context << 1) | getPixel(reference, columnX, rowY + 1);
        context = (context << 1) | getPixel(reference, columnX + 1, rowY + 1);
      } else {
        context = getPixel(bitmap, x - 1, y - 1);
        context = (context << 1) | getPixel(bitmap, x, y - 1);
        context = (context << 1) | getPixel(bitmap, x + 1, y - 1);
        context = (context << 1) | getPixel(bitmap, x - 1, y);
        context = (context << 1) | getPixel(reference, columnX, rowY - 1);
        context = (context << 1) | getPixel(reference, columnX - 1, rowY);
        context = (context << 1) | getPixel(reference, columnX, rowY);
        context = (context << 1) | getPixel(reference, columnX + 1, rowY);
        context = (context << 1) | getPixel(reference, columnX, rowY + 1);
        context = (context << 1) | getPixel(reference, columnX + 1, rowY + 1);
      }
      if (decoder.decode(contexts, context) === 1) setPixel(bitmap, x, y);
    }
  }
  return bitmap;
}

function predict(reference: Bitmap, x: number, y: number): number | undefined {
  const center = getPixel(reference, x, y);
  for (let row = y - 1; row <= y + 1; row++) {
    for (let column = x - 1; column <= x + 1; column++) {
      if (getPixel(reference, column, row) !== center) return undefined;
    }
  }
  return center;
}
