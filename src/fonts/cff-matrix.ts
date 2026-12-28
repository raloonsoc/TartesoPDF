import { type CffDict, dictOperands } from './cff-index.ts';
import { type FontTransform, parseTransform } from './font-transform.ts';

const TOP_FONT_MATRIX = 1207;
const DEFAULT_UNITS_PER_EM = 1000;
const MIN_UNITS_PER_EM = 16;
const MAX_UNITS_PER_EM = 16_384;
const MAX_LINEAR_TERM = MAX_UNITS_PER_EM / MIN_UNITS_PER_EM;

export type FontMatrix = FontTransform;

export type ScaledMatrix = {
  readonly matrix: FontMatrix;
  readonly units: number;
};

const DEFAULT_MATRIX: FontMatrix = [1 / DEFAULT_UNITS_PER_EM, 0, 0, 1 / DEFAULT_UNITS_PER_EM, 0, 0];

export function readFontMatrix(dict: CffDict): FontMatrix | undefined {
  const operands = dictOperands(dict, TOP_FONT_MATRIX);
  if (operands === undefined || operands.length < 6) return undefined;
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = operands;
  if (![a, b, c, d, e, f].every(Number.isFinite) || a * d === b * c) return undefined;
  return [a, b, c, d, e, f];
}

function concatenate(first: FontMatrix, second: FontMatrix): FontMatrix {
  const [a, b, c, d, e, f] = first;
  const [ta, tb, tc, td, te, tf] = second;
  return [
    a * ta + b * tc,
    a * tb + b * td,
    c * ta + d * tc,
    c * tb + d * td,
    e * ta + f * tc + te,
    e * tb + f * td + tf,
  ];
}

export function scaledMatrix(
  top: FontMatrix | undefined,
  fontDict: FontMatrix | undefined,
): ScaledMatrix {
  const both = top !== undefined && fontDict !== undefined;
  const candidates = [
    both ? concatenate(fontDict, top) : undefined,
    fontDict,
    top === undefined && fontDict !== undefined ? concatenate(fontDict, DEFAULT_MATRIX) : undefined,
    top,
  ];
  for (const matrix of candidates) {
    if (matrix === undefined) continue;
    const units = Math.round(1 / Math.hypot(matrix[0], matrix[1]));
    if (units >= MIN_UNITS_PER_EM && units <= MAX_UNITS_PER_EM) return { matrix, units };
  }
  return { matrix: DEFAULT_MATRIX, units: DEFAULT_UNITS_PER_EM };
}

export function glyphTransform(
  scaled: ScaledMatrix,
  unitsPerEm: number,
): FontTransform | undefined {
  return parseTransform(scaled.matrix, unitsPerEm, MAX_LINEAR_TERM);
}
