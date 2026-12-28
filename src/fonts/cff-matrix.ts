import { type CffDict, dictOperands } from './cff-index.ts';
import type { FontTransform } from './font-transform.ts';

const TOP_FONT_MATRIX = 1207;
const DEFAULT_UNITS_PER_EM = 1000;
const MIN_UNITS_PER_EM = 16;
const MAX_UNITS_PER_EM = 16_384;
const MAX_LINEAR_TERM = MAX_UNITS_PER_EM / MIN_UNITS_PER_EM;
const DEGENERATE_TOLERANCE = 1e-3;
const IDENTITY_TOLERANCE = 1e-3;
const IDENTITY: FontTransform = [1, 0, 0, 1, 0, 0];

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

function unitsFor([a, b, c, d, e, f]: FontMatrix): number | undefined {
  const size = Math.hypot(a, b) * Math.hypot(c, d);
  if (!(Math.abs(a * d - b * c) > DEGENERATE_TOLERANCE * size)) return undefined;
  if (!(Math.abs(e) <= 1 && Math.abs(f) <= 1)) return undefined;
  const units = Math.round(1 / Math.hypot(a, b));
  return units >= MIN_UNITS_PER_EM && units <= MAX_UNITS_PER_EM ? units : undefined;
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
    const units = unitsFor(matrix);
    if (units !== undefined) return { matrix, units };
  }
  return { matrix: DEFAULT_MATRIX, units: DEFAULT_UNITS_PER_EM };
}

export function glyphTransform(
  scaled: ScaledMatrix,
  unitsPerEm: number,
): FontTransform | undefined {
  const [a, b, c, d, e, f] = scaled.matrix;
  const placed: FontTransform = [
    a * unitsPerEm,
    b * unitsPerEm,
    c * unitsPerEm,
    d * unitsPerEm,
    e * unitsPerEm,
    f * unitsPerEm,
  ];
  if (!placed.slice(0, 4).every((value) => Math.abs(value) <= MAX_LINEAR_TERM)) return undefined;
  const unchanged = placed.every(
    (value, index) => Math.abs(value - (IDENTITY[index] ?? 0)) <= IDENTITY_TOLERANCE,
  );
  return unchanged ? undefined : placed;
}
