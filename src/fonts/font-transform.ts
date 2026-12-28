import type { Outline } from './outline.ts';

const IDENTITY_TOLERANCE = 1e-3;

export type FontTransform = readonly [number, number, number, number, number, number];

export function transformOutline(outline: Outline, transform: FontTransform): Outline {
  const [a, b, c, d, e, f] = transform;
  const points = outline.points.slice();
  for (let index = 0; index < points.length; index += 2) {
    const x = points[index] ?? 0;
    const y = points[index + 1] ?? 0;
    points[index] = a * x + c * y + e;
    points[index + 1] = b * x + d * y + f;
  }
  return { verbs: outline.verbs, points };
}

export function parseTransform(
  matrix: readonly number[],
  unitsPerEm: number,
  maxLinearTerm: number,
): FontTransform | undefined {
  const [a, b, c, d, e, f] = matrix.map((value) => value * unitsPerEm);
  if (a === undefined || b === undefined || c === undefined) return undefined;
  if (d === undefined || e === undefined || f === undefined) return undefined;
  const linear = [a, b, c, d];
  if (!linear.every((value) => Math.abs(value) <= maxLinearTerm)) return undefined;
  if (!(Math.abs(e) <= unitsPerEm && Math.abs(f) <= unitsPerEm)) return undefined;
  if (!(Math.abs(a * d - b * c) > IDENTITY_TOLERANCE)) return undefined;
  const identity = [1, 0, 0, 1, 0, 0];
  const unchanged = [a, b, c, d, e, f].every(
    (value, index) => Math.abs(value - (identity[index] ?? 0)) <= IDENTITY_TOLERANCE,
  );
  return unchanged ? undefined : [a, b, c, d, e, f];
}
