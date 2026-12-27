import { baseEncoding } from './encodings.ts';
import { BrokenCharstringError, FontError } from './font-error.ts';
import type { Outline } from './outline.ts';
import type { OutlineFont } from './outline-font.ts';
import { runType1Charstring } from './type-1-charstring.ts';
import type { SeacOutlines } from './type-2-charstring.ts';
import { type FontTransform, readType1Program } from './type1-program.ts';

const MAX_SEAC_DEPTH = 8;
const BYTE_COUNT = 256;
const EMPTY_OUTLINE: Outline = { verbs: new Uint8Array(0), points: new Float64Array(0) };

type GlyphResult = {
  readonly outline: Outline;
  readonly advanceWidth: number;
};

function transformOutline(outline: Outline, transform: FontTransform): Outline {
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

export function parseType1(input: Uint8Array): OutlineFont {
  const program = readType1Program(input);
  const { subrs, glyphNames, glyphByName, charStrings, encodingNames, codeToGlyph, unitsPerEm } =
    program;
  const { transform } = program;
  const standard = baseEncoding('StandardEncoding');
  const cache = new Map<number, GlyphResult>();
  const activeGlyphs = new Set<number>();

  function glyphForStandardCode(code: number): number | undefined {
    const name = standard[code];
    if (name === undefined) return undefined;
    return glyphByName.get(name);
  }

  function runGlyph(glyph: number, depth: number): GlyphResult {
    const cached = cache.get(glyph);
    if (cached !== undefined) return cached;
    if (depth > MAX_SEAC_DEPTH) throw new FontError('El anidamiento de seac Type 1 supera el tope');
    if (activeGlyphs.has(glyph)) throw new FontError('Ciclo entre glifos Type 1');
    const glyphBytes = charStrings[glyph];
    if (glyphBytes === undefined) throw new FontError(`Glifo Type 1 fuera de rango: ${glyph}`);
    activeGlyphs.add(glyph);
    try {
      const result = runType1Charstring(glyphBytes, {
        localSubrs: subrs,
        resolveSeac(baseCode, accentCode): SeacOutlines | undefined {
          const baseGlyph = glyphForStandardCode(baseCode);
          const accentGlyph = glyphForStandardCode(accentCode);
          if (baseGlyph === undefined || accentGlyph === undefined) return undefined;
          if (depth >= MAX_SEAC_DEPTH) {
            throw new FontError('El anidamiento de seac Type 1 supera el tope');
          }
          return {
            base: runGlyph(baseGlyph, depth + 1).outline,
            accent: runGlyph(accentGlyph, depth + 1).outline,
          };
        },
      });
      cache.set(glyph, result);
      return result;
    } finally {
      activeGlyphs.delete(glyph);
    }
  }

  function glyphIsValid(glyph: number): boolean {
    return Number.isInteger(glyph) && glyph >= 0 && glyph < charStrings.length;
  }

  return {
    unitsPerEm,
    glyphCount: charStrings.length,
    isCidKeyed: false,
    damage: [],
    reliableNames: true,
    reliableEncoding: true,
    glyphForName(name: string): number | undefined {
      return glyphByName.get(name);
    },
    glyphForCid(): number | undefined {
      return undefined;
    },
    glyphForEncodingCode(code: number): number {
      if (!Number.isInteger(code) || code < 0 || code >= BYTE_COUNT) return 0;
      return codeToGlyph[code] ?? 0;
    },
    encodingNameForCode(code: number): string | undefined {
      if (!Number.isInteger(code) || code < 0 || code >= BYTE_COUNT) return undefined;
      const glyph = codeToGlyph[code] ?? 0;
      if (glyph <= 0) return undefined;
      return encodingNames[code];
    },
    glyphName(glyph: number): string | undefined {
      if (!glyphIsValid(glyph)) return undefined;
      return glyphNames[glyph];
    },
    advanceWidth(glyph: number): number {
      if (!glyphIsValid(glyph)) return 0;
      try {
        return runGlyph(glyph, 0).advanceWidth;
      } catch (error) {
        if (error instanceof BrokenCharstringError) return error.advanceWidth;
        throw error;
      }
    },
    outline(glyph: number): Outline {
      if (!glyphIsValid(glyph)) return EMPTY_OUTLINE;
      const { outline } = runGlyph(glyph, 0);
      return transform === undefined ? outline : transformOutline(outline, transform);
    },
  };
}
