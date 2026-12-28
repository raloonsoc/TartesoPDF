import type { Outline } from './outline.ts';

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
