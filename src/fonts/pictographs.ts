import { type PictographFace, pictographFaceFor } from './font-family.ts';
import { WEBDINGS, WINGDINGS, WINGDINGS_2, WINGDINGS_3 } from './pictograph-data.ts';
import { MARLETT } from './pictograph-marlett.ts';
import { type FallbackGlyph, symbolGlyphForUnicode } from './standard-fonts.ts';

const FIRST_TABLE_CODE = 0x20;
const LAST_TABLE_CODE = 0xff;
const PRIVATE_USE_OFFSET = 0xf000;
const PRIVATE_USE_START = 0xe000;
const PRIVATE_USE_END = 0xf8ff;
const SPACE = 0x20;

type Table = () => ReadonlyMap<number, number>;

function packedTable(packed: string): Table {
  let table: ReadonlyMap<number, number> | undefined;
  return () => {
    if (table !== undefined) return table;
    const entries = new Map<number, number>();
    for (const [index, hex] of packed.split(' ').entries()) {
      const codePoint = Number.parseInt(hex, 16);
      if (codePoint !== 0) entries.set(FIRST_TABLE_CODE + index, codePoint);
    }
    table = entries;
    return table;
  };
}

const TABLES: Readonly<Record<PictographFace, Table>> = {
  wingdings: packedTable(WINGDINGS),
  wingdings2: packedTable(WINGDINGS_2),
  wingdings3: packedTable(WINGDINGS_3),
  webdings: packedTable(WEBDINGS),
  marlett: () => MARLETT,
};

export type PictographGlyph =
  | { readonly kind: 'glyph'; readonly glyph: FallbackGlyph }
  | { readonly kind: 'blank'; readonly spacing: FallbackGlyph | undefined }
  | { readonly kind: 'missing'; readonly code: number | undefined };

export type PictographFont = {
  glyphFor(code: number | undefined, text: string | undefined): PictographGlyph;
};

function isTableCode(code: number): boolean {
  return code >= FIRST_TABLE_CODE && code <= LAST_TABLE_CODE;
}

function singleCodePoint(text: string | undefined): number | undefined {
  const codePoint = text?.codePointAt(0);
  if (codePoint === undefined || text?.length !== String.fromCodePoint(codePoint).length) {
    return undefined;
  }
  return codePoint;
}

function symbolFor(
  table: ReadonlyMap<number, number>,
  code: number | undefined,
  text: string | undefined,
): { readonly code: number | undefined; readonly codePoint: number | undefined } {
  const mapped = singleCodePoint(text);
  if (mapped !== undefined && isTableCode(mapped - PRIVATE_USE_OFFSET)) {
    const low = mapped - PRIVATE_USE_OFFSET;
    return { code: low, codePoint: table.get(low) };
  }
  const privateUse =
    mapped !== undefined && mapped >= PRIVATE_USE_START && mapped <= PRIVATE_USE_END;
  if (mapped !== undefined && mapped > LAST_TABLE_CODE && !privateUse) {
    return { code, codePoint: mapped };
  }
  const own = code ?? mapped;
  return { code: own, codePoint: own === undefined ? undefined : table.get(own) };
}

export function resolvePictographs(
  names: readonly (string | undefined)[],
): PictographFont | undefined {
  for (const name of names) {
    if (name === undefined) continue;
    const face = pictographFaceFor(name);
    if (face === undefined) continue;
    const table = TABLES[face];
    return {
      glyphFor(code, text) {
        const symbol = symbolFor(table(), code, text);
        if (symbol.codePoint === SPACE) {
          return { kind: 'blank', spacing: symbolGlyphForUnicode(' ') };
        }
        const glyph =
          symbol.codePoint === undefined
            ? undefined
            : symbolGlyphForUnicode(String.fromCodePoint(symbol.codePoint));
        return glyph === undefined
          ? { kind: 'missing', code: symbol.code }
          : { kind: 'glyph', glyph };
      },
    };
  }
  return undefined;
}
