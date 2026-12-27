import type { Bitmap, CombinationOperator } from './bitmap.ts';
import { ImageError } from './image-error.ts';
import { ArithmeticDecoder } from './jbig2-arithmetic.ts';
import { type Budget, spendWork } from './jbig2-budget.ts';
import {
  type AdaptivePixel,
  decodeGeneric,
  genericContextSize,
  nominalAdaptiveCount,
} from './jbig2-generic.ts';
import { decodeHalftone, decodePatterns } from './jbig2-halftone.ts';
import { decodeMmr } from './jbig2-mmr.ts';
import { decodeRefinement, REFINEMENT_CONTEXTS } from './jbig2-refinement.ts';
import { type ByteCursor, createByteCursor, type Segment } from './jbig2-segments.ts';

export type RegionInfo = {
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
  readonly operator: CombinationOperator;
};

const OPERATORS: readonly CombinationOperator[] = ['or', 'and', 'xor', 'xnor', 'replace'];
const ROW_COUNT_BYTES = 4;

export function combinationOperator(code: number): CombinationOperator {
  const operator = OPERATORS[code];
  if (operator === undefined) throw new ImageError(`JBIG2: operador de combinación ${code}`);
  return operator;
}

export function readRegionInfo(cursor: ByteCursor): RegionInfo {
  return {
    width: cursor.u32(),
    height: cursor.u32(),
    x: cursor.u32(),
    y: cursor.u32(),
    operator: combinationOperator(cursor.u8() & 7),
  };
}

export function readAdaptive(cursor: ByteCursor, count: number): readonly AdaptivePixel[] {
  return Array.from({ length: count }, () => ({ x: cursor.i8(), y: cursor.i8() }));
}

export function decodeGenericSegment(
  cursor: ByteCursor,
  info: RegionInfo,
  segment: Segment,
  budget: Budget,
): Bitmap {
  const flags = cursor.u8();
  const mmr = (flags & 1) === 1;
  const template = (flags >> 1) & 3;
  const extended = (flags & 16) !== 0 && template === 0;
  const adaptive = mmr ? [] : readAdaptive(cursor, nominalAdaptiveCount(template, extended));
  let data = cursor.rest();
  let height = info.height;
  if (segment.unknownLength && !segment.truncated) {
    const rows = createByteCursor(data.subarray(data.length - ROW_COUNT_BYTES)).u32();
    height = Math.min(height, rows);
    data = data.subarray(0, data.length - ROW_COUNT_BYTES);
  }
  if (mmr) {
    spendWork(budget, info.width * height);
    return decodeMmr(data, info.width, height);
  }
  return decodeGeneric(
    new ArithmeticDecoder(data),
    new Uint8Array(genericContextSize(template)),
    {
      width: info.width,
      height,
      template,
      extended,
      typical: (flags & 8) !== 0,
      adaptive,
    },
    budget,
  );
}

export function decodeRefinementSegment(
  cursor: ByteCursor,
  info: RegionInfo,
  reference: Bitmap,
  budget: Budget,
): Bitmap {
  const flags = cursor.u8();
  const template = flags & 1;
  const adaptive = template === 0 ? readAdaptive(cursor, 2) : [];
  return decodeRefinement(
    new ArithmeticDecoder(cursor.rest()),
    new Uint8Array(REFINEMENT_CONTEXTS),
    {
      width: info.width,
      height: info.height,
      template,
      typical: (flags & 2) !== 0,
      adaptive,
      reference,
      offsetX: 0,
      offsetY: 0,
    },
    budget,
  );
}

export function decodePatternSegment(data: Uint8Array, budget: Budget): readonly Bitmap[] {
  const cursor = createByteCursor(data);
  const flags = cursor.u8();
  const width = cursor.u8();
  const height = cursor.u8();
  const count = cursor.u32() + 1;
  const mmr = (flags & 1) === 1;
  const template = (flags >> 1) & 3;
  return decodePatterns({ data: cursor.rest(), mmr, template, width, height, count }, budget);
}

export function decodeHalftoneSegment(
  cursor: ByteCursor,
  info: RegionInfo,
  patterns: readonly Bitmap[],
  budget: Budget,
): Bitmap {
  const flags = cursor.u8();
  const gridWidth = cursor.u32();
  const gridHeight = cursor.u32();
  const gridX = cursor.i32();
  const gridY = cursor.i32();
  const stepX = cursor.u16();
  const stepY = cursor.u16();
  return decodeHalftone(
    {
      data: cursor.rest(),
      width: info.width,
      height: info.height,
      mmr: (flags & 1) === 1,
      template: (flags >> 1) & 3,
      skip: (flags & 8) !== 0,
      operator: combinationOperator((flags >> 4) & 7),
      defaultPixel: flags >> 7 === 1 ? 1 : 0,
      gridWidth,
      gridHeight,
      gridX,
      gridY,
      stepX,
      stepY,
      patterns,
    },
    budget,
  );
}
