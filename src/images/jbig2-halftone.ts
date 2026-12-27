import {
  type Bitmap,
  type CombinationOperator,
  combineBitmap,
  createBitmap,
  getPixel,
  setPixel,
} from './bitmap.ts';
import { ImageError } from './image-error.ts';
import { MAX_JBIG2_GRID_CELLS, MAX_JBIG2_PATTERNS } from './image-limits.ts';
import { ArithmeticDecoder } from './jbig2-arithmetic.ts';
import { bitmapBytes, type Budget, reserveWork, spendMemory, spendWork } from './jbig2-budget.ts';
import { decodeGeneric, genericContextSize } from './jbig2-generic.ts';
import { decodeMmr } from './jbig2-mmr.ts';

export type PatternParameters = {
  readonly data: Uint8Array;
  readonly mmr: boolean;
  readonly template: number;
  readonly width: number;
  readonly height: number;
  readonly count: number;
};

const PATTERN_COST = 64;
const GRID_FRACTION = 256;

export function decodePatterns(parameters: PatternParameters, budget: Budget): readonly Bitmap[] {
  const { data, mmr, template, width, height, count } = parameters;
  if (width === 0 || height === 0 || count > MAX_JBIG2_PATTERNS) {
    throw new ImageError(
      `JBIG2: diccionario de patrones no válido: ${count} de ${width} × ${height}`,
    );
  }
  const collective = mmr
    ? decodeMmr(data, width * count, height, budget)
    : decodeGeneric(
        new ArithmeticDecoder(data),
        new Uint8Array(genericContextSize(template)),
        {
          width: width * count,
          height,
          template,
          extended: false,
          typical: false,
          adaptive: [
            { x: -width, y: 0 },
            { x: -3, y: -1 },
            { x: 2, y: -2 },
            { x: -2, y: -2 },
          ],
        },
        budget,
      );
  return Array.from({ length: count }, (_, index) => {
    spendWork(budget, width * height + PATTERN_COST);
    spendMemory(budget, bitmapBytes(width, height));
    const pattern = createBitmap(width, height);
    combineBitmap(pattern, collective, -index * width, 0, 'replace');
    return pattern;
  });
}

export type HalftoneParameters = {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly mmr: boolean;
  readonly template: number;
  readonly skip: boolean;
  readonly operator: CombinationOperator;
  readonly defaultPixel: 0 | 1;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly gridX: number;
  readonly gridY: number;
  readonly stepX: number;
  readonly stepY: number;
  readonly patterns: readonly Bitmap[];
};

type Place = (column: number, row: number) => { readonly x: number; readonly y: number };

export function decodeHalftone(parameters: HalftoneParameters, budget: Budget): Bitmap {
  const { gridWidth, gridHeight, patterns, width, height } = parameters;
  const [sample] = patterns;
  if (sample === undefined) throw new ImageError('JBIG2: semitonos sin patrones');
  const cells = gridWidth * gridHeight;
  if (cells > MAX_JBIG2_GRID_CELLS) {
    throw new ImageError(`JBIG2: rejilla de semitonos demasiado grande: ${cells}`);
  }
  const cellCost = sample.width * sample.height + PATTERN_COST;
  reserveWork(budget, width * height + cells * cellCost);
  for (let y = 0; y < height; y++) budget.chargeWork?.(width);
  const place: Place = (column, row) => ({
    x: Math.floor(
      (parameters.gridX + row * parameters.stepY + column * parameters.stepX) / GRID_FRACTION,
    ),
    y: Math.floor(
      (parameters.gridY + row * parameters.stepX - column * parameters.stepY) / GRID_FRACTION,
    ),
  });
  const region = createBitmap(width, height, parameters.defaultPixel);
  if (cells === 0) return region;
  const values = decodeGrayImage(parameters, sample, place, budget);
  const last = patterns.length - 1;
  for (let row = 0; row < gridHeight; row++) {
    for (let column = 0; column < gridWidth; column++) {
      budget.chargeWork?.(cellCost);
      const pattern = patterns[Math.min(values[row * gridWidth + column] ?? 0, last)] ?? sample;
      const { x, y } = place(column, row);
      combineBitmap(region, pattern, x, y, parameters.operator);
    }
  }
  return region;
}

function skippedCells(parameters: HalftoneParameters, sample: Bitmap, place: Place): Bitmap {
  const skip = createBitmap(parameters.gridWidth, parameters.gridHeight);
  for (let row = 0; row < skip.height; row++) {
    for (let column = 0; column < skip.width; column++) {
      const { x, y } = place(column, row);
      const outside =
        x + sample.width <= 0 ||
        x >= parameters.width ||
        y + sample.height <= 0 ||
        y >= parameters.height;
      if (outside) setPixel(skip, column, row);
    }
  }
  return skip;
}

function decodeGrayImage(
  parameters: HalftoneParameters,
  sample: Bitmap,
  place: Place,
  budget: Budget,
): Uint32Array {
  const { gridWidth, gridHeight, template, data, mmr } = parameters;
  const bits = Math.max(Math.ceil(Math.log2(parameters.patterns.length)), 1);
  const skip = parameters.skip && !mmr ? skippedCells(parameters, sample, place) : undefined;
  const decoder = mmr ? undefined : new ArithmeticDecoder(data);
  const contexts = new Uint8Array(genericContextSize(template));
  const adaptive = [
    { x: template <= 1 ? 3 : 2, y: -1 },
    { x: -3, y: -1 },
    { x: 2, y: -2 },
    { x: -2, y: -2 },
  ];
  const values = new Uint32Array(gridWidth * gridHeight);
  const above = createBitmap(gridWidth, gridHeight);
  let offset = 0;
  for (let bit = bits - 1; bit >= 0; bit--) {
    let plane: Bitmap;
    if (decoder === undefined) {
      const decoded = decodeMmr(data.subarray(offset), gridWidth, gridHeight, budget);
      offset += decoded.bytesRead;
      plane = decoded;
    } else {
      const shape = { width: gridWidth, height: gridHeight, template, adaptive };
      const options = { ...shape, extended: false, typical: false };
      plane = decodeGeneric(decoder, contexts, skip ? { ...options, skip } : options, budget);
    }
    combineBitmap(above, plane, 0, 0, 'xor');
    for (let row = 0; row < gridHeight; row++) {
      for (let column = 0; column < gridWidth; column++) {
        const index = row * gridWidth + column;
        values[index] = (values[index] ?? 0) | (getPixel(above, column, row) << bit);
      }
    }
  }
  return values;
}
