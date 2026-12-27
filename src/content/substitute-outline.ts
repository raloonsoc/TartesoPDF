import type { FallbackGlyph } from '../fonts/standard-fonts.ts';
import { scaleOutline } from './embedded-program.ts';
import type { Path } from './path.ts';

export const MIN_GLYPH_STRETCH = 0.5;
export const MAX_GLYPH_STRETCH = 1.25;
const STRETCH_TOLERANCE = 0.01;

function stretchFor(found: FallbackGlyph, pdfAdvance: number | undefined): number {
  if (pdfAdvance === undefined || pdfAdvance <= 0) return 1;
  const natural = found.font.advanceWidth(found.glyph) / found.font.unitsPerEm;
  if (!(natural > 0)) return 1;
  const ratio = pdfAdvance / natural;
  if (Math.abs(ratio - 1) <= STRETCH_TOLERANCE) return 1;
  return Math.min(MAX_GLYPH_STRETCH, Math.max(MIN_GLYPH_STRETCH, ratio));
}

export function substituteOutline(
  found: FallbackGlyph,
  pdfAdvance: number | undefined,
): Path | undefined {
  const path = scaleOutline(found.font.unitsPerEm, found.font.outline(found.glyph));
  if (path === undefined) return undefined;
  const stretch = stretchFor(found, pdfAdvance);
  if (stretch === 1) return path;
  const points = path.points.slice();
  for (let index = 0; index < points.length; index += 2) {
    points[index] = (points[index] ?? 0) * stretch;
  }
  return { verbs: path.verbs, points };
}
