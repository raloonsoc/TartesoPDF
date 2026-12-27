import type { ArithmeticDecoder } from './jbig2-arithmetic.ts';
import { type Bitmap, createBitmap, getPixel } from './bitmap.ts';
import { type Budget, reserveWork } from './jbig2-budget.ts';

export type AdaptivePixel = {
  readonly x: number;
  readonly y: number;
};

export type GenericParameters = {
  readonly width: number;
  readonly height: number;
  readonly template: number;
  readonly extended: boolean;
  readonly typical: boolean;
  readonly adaptive: readonly AdaptivePixel[];
  readonly skip?: Bitmap;
};

type Template = {
  readonly rights: readonly [number, number];
  readonly bits: readonly [number, number, number];
  readonly typical: number;
  readonly nominal: readonly AdaptivePixel[];
};

const MOVED_PIXELS_PER_COST = 4;

const at = (x: number, y: number): AdaptivePixel => ({ x, y });

const TEMPLATES: readonly Template[] = [
  {
    rights: [2, 3],
    bits: [5, 7, 4],
    typical: 0x9b25,
    nominal: [at(3, -1), at(-3, -1), at(2, -2), at(-2, -2)],
  },
  { rights: [2, 3], bits: [4, 6, 3], typical: 0x0795, nominal: [at(3, -1)] },
  { rights: [1, 2], bits: [3, 5, 2], typical: 0x00e5, nominal: [at(2, -1)] },
  { rights: [0, 2], bits: [0, 6, 4], typical: 0x0195, nominal: [at(2, -1)] },
];

const EXTENDED_NOMINAL: readonly AdaptivePixel[] = [
  at(-2, 0),
  at(0, -2),
  at(-2, -1),
  at(-1, -2),
  at(1, -2),
  at(2, -1),
  at(-3, 0),
  at(-4, 0),
  at(2, -2),
  at(3, -1),
  at(-2, -2),
  at(-3, -1),
];

type Moved = {
  readonly x: number;
  readonly y: number;
  readonly bit: number;
};

export function genericContextSize(template: number): number {
  const [above, previous, current] = templateOf(template).bits;
  return 1 << (above + previous + current);
}

export function nominalAdaptiveCount(template: number, extended: boolean): number {
  return extended ? EXTENDED_NOMINAL.length : templateOf(template).nominal.length;
}

export function decodeGeneric(
  decoder: ArithmeticDecoder,
  contexts: Uint8Array,
  parameters: GenericParameters,
  budget: Budget,
): Bitmap {
  const { width, height, skip } = parameters;
  const template = templateOf(parameters.template);
  const moved = movedPixels(template, parameters);
  const pixelCost = 1 + Math.ceil(moved.length / MOVED_PIXELS_PER_COST);
  const rowCost = width * pixelCost + 1;
  reserveWork(budget, rowCost * height);
  const bitmap = createBitmap(width, height);
  const movedMask = moved.reduce((mask, pixel) => mask | (1 << pixel.bit), 0);
  const [rightAbove, rightPrevious] = template.rights;
  const [bitsAbove, bitsPrevious, bitsCurrent] = template.bits;
  const maskAbove = (1 << bitsAbove) - 1;
  const maskPrevious = (1 << bitsPrevious) - 1;
  const maskCurrent = (1 << bitsCurrent) - 1;
  const { data, stride } = bitmap;
  let typical = 0;
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    budget.chargeWork?.(rowCost);
    if (parameters.typical) {
      typical ^= decoder.decode(contexts, template.typical);
      if (typical === 1) {
        if (y > 0) data.copyWithin(row, row - stride, row);
        continue;
      }
    }
    const aboveRow = y >= 2 && bitsAbove > 0 ? row - 2 * stride : -1;
    const previousRow = y >= 1 ? row - stride : -1;
    let above = 0;
    for (let x = 0; x < rightAbove; x++) above = (above << 1) | sample(data, aboveRow, x, width);
    let previous = 0;
    for (let x = 0; x < rightPrevious; x++) {
      previous = (previous << 1) | sample(data, previousRow, x, width);
    }
    let current = 0;
    for (let x = 0; x < width; x++) {
      above = ((above << 1) | sample(data, aboveRow, x + rightAbove, width)) & maskAbove;
      previous =
        ((previous << 1) | sample(data, previousRow, x + rightPrevious, width)) & maskPrevious;
      let pixel = 0;
      if (skip === undefined || getPixel(skip, x, y) === 0) {
        let context = (((above << bitsPrevious) | previous) << bitsCurrent) | current;
        if (movedMask !== 0) {
          context &= ~movedMask;
          for (const adaptive of moved) {
            context |= getPixel(bitmap, x + adaptive.x, y + adaptive.y) << adaptive.bit;
          }
        }
        pixel = decoder.decode(contexts, context);
      }
      if (pixel === 1) {
        const index = row + (x >> 3);
        data[index] = (data[index] ?? 0) | (0x80 >> (x & 7));
      }
      current = ((current << 1) | pixel) & maskCurrent;
    }
  }
  return bitmap;
}

function sample(data: Uint8Array, row: number, x: number, width: number): number {
  if (row < 0 || x >= width) return 0;
  return ((data[row + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
}

function templateOf(template: number): Template {
  const found = TEMPLATES[template] ?? TEMPLATES[0];
  if (found === undefined) throw new RangeError('Plantilla genérica desconocida');
  return found;
}

function movedPixels(template: Template, parameters: GenericParameters): readonly Moved[] {
  const nominal = parameters.extended ? EXTENDED_NOMINAL : template.nominal;
  const [rightAbove, rightPrevious] = template.rights;
  const [, bitsPrevious, bitsCurrent] = template.bits;
  const moved: Moved[] = [];
  for (const [index, home] of nominal.entries()) {
    const actual = parameters.adaptive[index] ?? home;
    if (actual.x === home.x && actual.y === home.y) continue;
    let bit = -home.x - 1;
    if (home.y === -1) bit = bitsCurrent + rightPrevious - home.x;
    if (home.y === -2) bit = bitsCurrent + bitsPrevious + rightAbove - home.x;
    moved.push({ x: actual.x, y: actual.y, bit });
  }
  return moved;
}
