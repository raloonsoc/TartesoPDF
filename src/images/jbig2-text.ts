import { type Bitmap, type CombinationOperator, combineBitmap, createBitmap } from './bitmap.ts';
import { ImageError } from './image-error.ts';
import { MAX_JBIG2_INSTANCES } from './image-limits.ts';
import { type Budget, spendWork } from './jbig2-budget.ts';
import type { TextCoding } from './jbig2-text-coding.ts';

export type TextParameters = {
  readonly width: number;
  readonly height: number;
  readonly instances: number;
  readonly logStrips: number;
  readonly corner: number;
  readonly transposed: boolean;
  readonly offset: number;
  readonly defaultPixel: 0 | 1;
  readonly operator: CombinationOperator;
  readonly symbols: readonly Bitmap[];
};

const INSTANCE_COST = 64;
const TOP_CORNER = 1;
const RIGHT_CORNER = 2;

export function decodeText(coding: TextCoding, parameters: TextParameters, budget: Budget): Bitmap {
  const { width, height, instances, logStrips, corner, transposed, offset, symbols } = parameters;
  if (instances > MAX_JBIG2_INSTANCES) {
    throw new ImageError(`JBIG2: demasiadas instancias de símbolos: ${instances}`);
  }
  spendWork(budget, width * height);
  const region = createBitmap(width, height, parameters.defaultPixel);
  const strips = 1 << logStrips;
  const top = (corner & TOP_CORNER) !== 0;
  const right = corner >= RIGHT_CORNER;
  const advancesBefore = transposed ? !top : right;
  let strip = -coding.stripDelta() * strips;
  let first = 0;
  let count = 0;
  while (count < instances) {
    spendWork(budget, INSTANCE_COST);
    strip += coding.stripDelta() * strips;
    first += coding.firstS();
    let position = first;
    for (let index = 0; ; index++) {
      if (index > 0) {
        const delta = coding.deltaS();
        if (delta === undefined) break;
        position += delta + offset;
      }
      if (count >= instances) break;
      const t = strip + coding.currentT(logStrips);
      const id = coding.symbolId();
      const symbol = symbols[id];
      if (symbol === undefined) throw new ImageError(`JBIG2: no existe el símbolo ${id}`);
      const bitmap = coding.instanceBitmap(symbol);
      spendWork(budget, bitmap.width * bitmap.height + INSTANCE_COST);
      const advance = (transposed ? bitmap.height : bitmap.width) - 1;
      if (advancesBefore) position += advance;
      const s = position;
      const crossSize = transposed ? bitmap.width : bitmap.height;
      const anchoredEnd = transposed ? right : !top;
      const across = anchoredEnd ? t - crossSize + 1 : t;
      const along = advancesBefore ? s - advance : s;
      const x = transposed ? across : along;
      const y = transposed ? along : across;
      combineBitmap(region, bitmap, x, y, parameters.operator);
      if (!advancesBefore) position += advance;
      count += 1;
    }
  }
  return region;
}
