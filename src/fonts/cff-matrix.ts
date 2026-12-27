import { type CffDict, dictOperands } from './cff-index.ts';

const TOP_FONT_MATRIX = 1207;
const DEFAULT_UNITS_PER_EM = 1000;
const MIN_UNITS_PER_EM = 16;
const MAX_UNITS_PER_EM = 16_384;

export function readMatrixScale(dict: CffDict): number | undefined {
  const matrix = dictOperands(dict, TOP_FONT_MATRIX);
  if (matrix === undefined || matrix.length < 6) return undefined;
  const scale = matrix[0];
  if (scale === undefined || !Number.isFinite(scale) || scale === 0) return undefined;
  return Math.abs(scale);
}

export function matrixUnits(top: number | undefined, fontDict: number | undefined): number {
  const combined = top === undefined || fontDict === undefined ? undefined : top * fontDict;
  for (const scale of [combined, fontDict, top]) {
    if (scale === undefined) continue;
    const units = Math.round(1 / scale);
    if (units >= MIN_UNITS_PER_EM && units <= MAX_UNITS_PER_EM) return units;
  }
  return DEFAULT_UNITS_PER_EM;
}
