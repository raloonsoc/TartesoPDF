import { emboldenOutline } from '../fonts/embolden.ts';
import type { FallbackGlyph } from '../fonts/standard-fonts.ts';
import { scaleOutline } from './embedded-program.ts';
import type { Path } from './path.ts';

const MIN_GLYPH_STRETCH = 0.5;
const STRETCH_TOLERANCE = 0.01;
export const DENSE_PERIMETER_EM = 10;

function stretchFor(found: FallbackGlyph, pdfAdvance: number | undefined): number {
  if (pdfAdvance === undefined || pdfAdvance <= 0) return 1;
  const natural = found.font.advanceWidth(found.glyph) / found.font.unitsPerEm;
  if (!(natural > 0)) return 1;
  const ratio = pdfAdvance / natural;
  if (ratio >= 1 - STRETCH_TOLERANCE) return 1;
  return Math.max(MIN_GLYPH_STRETCH, ratio);
}

export function substituteOutline(
  found: FallbackGlyph,
  pdfAdvance: number | undefined,
): Path | undefined {
  const path = scaleOutline(found.font.unitsPerEm, found.font.outline(found.glyph));
  if (path === undefined) return undefined;
  const stretched = stretchOutline(
    path,
    stretchFor(found, pdfAdvance ?? found.standardAdvance?.()),
  );
  return found.emboldening === undefined
    ? stretched
    : emboldenOutline(stretched, found.emboldening, DENSE_PERIMETER_EM);
}

function stretchOutline(path: Path, stretch: number): Path {
  if (stretch === 1) return path;
  const points = path.points.slice();
  for (let index = 0; index < points.length; index += 2) {
    points[index] = (points[index] ?? 0) * stretch;
  }
  return { verbs: path.verbs, points };
}
