import {
  type CffCharsetData,
  identityCffCharset,
  identitySids,
  readCffCharset,
  readCffCidCharset,
  readCffEncoding,
} from './cff-encoding.ts';
import { readCidFontDicts, readFdSelect } from './cff-cid.ts';
import {
  dictNumber,
  parseDict,
  parseIndex,
  requireOffset,
  requireReadable,
  tolerate,
} from './cff-index.ts';
import { glyphTransform, readFontMatrix, scaledMatrix } from './cff-matrix.ts';
import { type FontTransform, transformOutline } from './font-transform.ts';
import { type CffFontDict, createPrivateReader, DAMAGED_FONT_DICT } from './cff-private.ts';
import { baseEncoding } from './encodings.ts';
import { BrokenCharstringError, FontError } from './font-error.ts';
import type { Outline } from './outline.ts';
import type { OutlineFont } from './outline-font.ts';
import { runType2Charstring, type Type2Context } from './type-2-charstring.ts';

const HEADER_MIN_SIZE = 4;
const CFF_MAJOR = 1;
const MAX_GLYPHS = 65_535;
const TOP_CHARSET = 15;
const TOP_ENCODING = 16;
const TOP_CHARSTRINGS = 17;
const TOP_CHARSTRING_TYPE = 1206;
const TOP_ROS = 1230;
const TOP_FDSELECT = 1237;
const BYTE_LIMIT = 256;
const MAX_SEAC_DEPTH = 8;
const MAX_OUTLINE_VERBS = 200_000;
const EMPTY_OUTLINE: Outline = { verbs: new Uint8Array(0), points: new Float64Array(0) };

type GlyphResult = {
  readonly outline: Outline;
  readonly advanceWidth: number;
};

type CffData = {
  readonly charStrings: readonly Uint8Array[];
  readonly fonts: readonly CffFontDict[];
  readonly fdSelect: Uint16Array | undefined;
  readonly globalSubrs: readonly Uint8Array[];
  readonly charset: CffCharsetData | undefined;
  readonly codeToGlyph: () => Int32Array;
  readonly cidToGlyph: ReadonlyMap<number, number> | undefined;
  readonly unitsPerEm: number;
  readonly transforms: readonly (FontTransform | undefined)[];
  readonly damage: readonly string[];
  readonly reliableNames: boolean;
  readonly reliableEncoding: boolean;
};

function parseCffData(bytes: Uint8Array): CffData {
  if (bytes.length < HEADER_MIN_SIZE) throw new FontError('La fuente CFF está truncada');
  if ((bytes[0] ?? 0) !== CFF_MAJOR) {
    throw new FontError(`Versión CFF no admitida: ${bytes[0] ?? 0}`);
  }
  const headerSize = bytes[2] ?? 0;
  const headerOffSize = bytes[3] ?? 0;
  if (headerSize < HEADER_MIN_SIZE || headerSize > bytes.length) {
    throw new FontError('Cabecera CFF inválida: hdrSize fuera de rango');
  }
  if (headerOffSize < 1 || headerOffSize > 4) {
    throw new FontError(`Cabecera CFF inválida: offSize ${headerOffSize}`);
  }
  const damage: string[] = [];
  let cursor = headerSize;
  const namesIndex = parseIndex(bytes, cursor, damage);
  cursor = namesIndex.next;
  const topIndex = parseIndex(bytes, cursor, damage);
  cursor = topIndex.next;
  const stringIndex = parseIndex(bytes, cursor, damage);
  cursor = stringIndex.next;
  const globalSubrs = tolerate<readonly Uint8Array[]>(
    damage,
    () => parseIndex(bytes, cursor, damage).entries,
    () => [],
  );
  const topBytes = topIndex.entries[0];
  if (topBytes === undefined) throw new FontError('La fuente CFF no tiene Top DICT');
  const top = parseDict(topBytes, damage);
  const isCidKeyed = top.has(TOP_ROS);
  const charstringType = dictNumber(top, TOP_CHARSTRING_TYPE) ?? 2;
  if (charstringType !== 2) {
    throw new FontError(`CharstringType CFF no admitido: ${charstringType}`);
  }
  const charStringsOffset = requireOffset(top, TOP_CHARSTRINGS, 'CharStrings');
  if (charStringsOffset >= bytes.length)
    throw new FontError('Los CharStrings CFF se salen del fichero');
  const charStrings = parseIndex(bytes, charStringsOffset, damage).entries;
  if (charStrings.length === 0 || charStrings.length > MAX_GLYPHS) {
    throw new FontError(`La fuente CFF tiene un número de glifos inválido: ${charStrings.length}`);
  }
  if (charStrings.every((charstring) => charstring.length === 0)) {
    throw new FontError('La fuente CFF no tiene ningún contorno legible');
  }
  const topMatrix = readFontMatrix(top);
  const readPrivate = createPrivateReader(bytes, damage);
  const charsetOffset = dictNumber(top, TOP_CHARSET) ?? 0;
  if (isCidKeyed) {
    const fonts = tolerate(
      damage,
      () => readCidFontDicts(bytes, top, damage, readPrivate),
      () => [DAMAGED_FONT_DICT],
    );
    const fdSelect = tolerate(
      damage,
      () => {
        const offset = requireOffset(top, TOP_FDSELECT, 'FDSelect');
        return readFdSelect(bytes, offset, charStrings.length, fonts.length, damage);
      },
      () => new Uint16Array(charStrings.length),
    );
    const cids = tolerate(
      damage,
      () => {
        requireReadable(top, TOP_CHARSET, 'charset');
        return readCffCidCharset(bytes, charsetOffset, charStrings.length);
      },
      () => identitySids(charStrings.length),
    );
    const cidToGlyph = new Map<number, number>();
    for (let glyph = 0; glyph < cids.length; glyph++) {
      const cid = cids[glyph] ?? 0;
      if (!cidToGlyph.has(cid)) cidToGlyph.set(cid, glyph);
    }
    const unencoded = new Int32Array(BYTE_LIMIT);
    const matrices = fonts.map((font) => scaledMatrix(topMatrix, font.matrix));
    const unitsPerEm = (matrices[fdSelect[0] ?? 0] ?? scaledMatrix(topMatrix, undefined)).units;
    return {
      charStrings,
      fonts,
      fdSelect,
      globalSubrs,
      charset: undefined,
      codeToGlyph: () => unencoded,
      cidToGlyph,
      unitsPerEm,
      transforms: matrices.map((matrix) => glyphTransform(matrix, unitsPerEm)),
      damage,
      reliableNames: true,
      reliableEncoding: true,
    };
  }
  let reliableNames = true;
  let reliableEncoding = true;
  const charset = tolerate(
    damage,
    () => {
      requireReadable(top, TOP_CHARSET, 'charset');
      return readCffCharset(bytes, charsetOffset, charStrings.length, stringIndex.entries);
    },
    () => {
      reliableNames = false;
      return identityCffCharset(charStrings.length, stringIndex.entries);
    },
  );
  const codeToGlyph = tolerate(
    damage,
    () => {
      requireReadable(top, TOP_ENCODING, 'Encoding');
      const offset = dictNumber(top, TOP_ENCODING) ?? 0;
      return readCffEncoding(bytes, offset, charStrings.length, charset);
    },
    () => {
      reliableEncoding = false;
      return readCffEncoding(bytes, 0, charStrings.length, charset);
    },
  );
  const scaled = scaledMatrix(topMatrix, undefined);
  return {
    charStrings,
    fonts: [readPrivate(top)],
    fdSelect: undefined,
    globalSubrs,
    charset,
    codeToGlyph,
    cidToGlyph: undefined,
    unitsPerEm: scaled.units,
    transforms: [glyphTransform(scaled, scaled.units)],
    damage,
    reliableNames,
    reliableEncoding,
  };
}

export function parseCff(bytes: Uint8Array): OutlineFont {
  const data = parseCffData(bytes);
  const cache = new Map<number, GlyphResult>();
  const activeGlyphs = new Set<number>();
  const standard = baseEncoding('StandardEncoding');

  function glyphForStandardCode(code: number): number | undefined {
    if (!data.reliableNames) throw new FontError('El seac CFF necesita un charset legible');
    const name = standard[code];
    if (name === undefined) return undefined;
    return data.charset?.glyphForName(name);
  }

  const transformed = new Map<number, GlyphResult>();

  function glyphTransformOf(glyph: number): FontTransform | undefined {
    return data.transforms[data.fdSelect?.[glyph] ?? 0];
  }

  function placedGlyph(glyph: number): GlyphResult {
    const transform = glyphTransformOf(glyph);
    if (transform === undefined) return runGlyph(glyph, 0);
    const cached = transformed.get(glyph);
    if (cached !== undefined) return cached;
    const result = runGlyph(glyph, 0);
    const placed = {
      outline: transformOutline(result.outline, transform),
      advanceWidth: result.advanceWidth * transform[0],
    };
    transformed.set(glyph, placed);
    return placed;
  }

  function runGlyph(glyph: number, depth: number): GlyphResult {
    const cached = cache.get(glyph);
    if (cached !== undefined) return cached;
    if (depth > MAX_SEAC_DEPTH) {
      throw new FontError(`El anidamiento de seac CFF supera el tope de ${MAX_SEAC_DEPTH}`);
    }
    if (activeGlyphs.has(glyph)) throw new FontError('Ciclo entre glifos CFF');
    const charstring = data.charStrings[glyph];
    if (charstring === undefined) throw new FontError(`Glifo CFF fuera de rango: ${glyph}`);
    const fdIndex = data.fdSelect === undefined ? 0 : (data.fdSelect[glyph] ?? 0);
    const font = data.fonts[fdIndex];
    if (font === undefined) throw new FontError(`Font DICT CFF fuera de rango: ${fdIndex}`);
    activeGlyphs.add(glyph);
    try {
      const context: Type2Context = {
        localSubrs: font.localSubrs,
        globalSubrs: data.globalSubrs,
        defaultWidthX: font.defaultWidthX,
        nominalWidthX: font.nominalWidthX,
        resolveSeac(baseCode, accentCode) {
          const baseGlyph = glyphForStandardCode(baseCode);
          const accentGlyph = glyphForStandardCode(accentCode);
          if (baseGlyph === undefined || accentGlyph === undefined) return undefined;
          if (depth >= MAX_SEAC_DEPTH) {
            throw new FontError(`El anidamiento de seac CFF supera el tope de ${MAX_SEAC_DEPTH}`);
          }
          return {
            base: runGlyph(baseGlyph, depth + 1).outline,
            accent: runGlyph(accentGlyph, depth + 1).outline,
          };
        },
      };
      const result = runType2Charstring(charstring, context);
      if (result.outline.verbs.length > MAX_OUTLINE_VERBS) {
        throw new FontError('El contorno CFF supera el tope de operadores');
      }
      cache.set(glyph, result);
      return result;
    } finally {
      activeGlyphs.delete(glyph);
    }
  }

  function glyphIsValid(glyph: number): boolean {
    return Number.isInteger(glyph) && glyph >= 0 && glyph < data.charStrings.length;
  }

  return {
    unitsPerEm: data.unitsPerEm,
    glyphCount: data.charStrings.length,
    isCidKeyed: data.cidToGlyph !== undefined,
    damage: data.damage,
    reliableNames: data.reliableNames,
    reliableEncoding: data.reliableEncoding,
    glyphForName(name: string): number | undefined {
      return data.charset?.glyphForName(name);
    },
    glyphForEncodingCode(code: number): number {
      if (!Number.isInteger(code) || code < 0 || code >= BYTE_LIMIT) return 0;
      return data.codeToGlyph()[code] ?? 0;
    },
    glyphForCid(cid: number): number | undefined {
      if (!Number.isInteger(cid) || cid < 0) return undefined;
      return data.cidToGlyph?.get(cid);
    },
    encodingNameForCode(code: number): string | undefined {
      if (!data.reliableNames) return undefined;
      if (!Number.isInteger(code) || code < 0 || code >= BYTE_LIMIT) return undefined;
      const glyph = data.codeToGlyph()[code] ?? 0;
      if (glyph <= 0) return undefined;
      return data.charset?.nameOf(glyph);
    },
    glyphName(glyph: number): string | undefined {
      if (!data.reliableNames || !glyphIsValid(glyph)) return undefined;
      return data.charset?.nameOf(glyph);
    },
    advanceWidth(glyph: number): number {
      if (!glyphIsValid(glyph)) return 0;
      const fontDict = data.fonts[data.fdSelect?.[glyph] ?? 0];
      if (fontDict?.reliableWidths === false) throw new FontError('Los anchos CFF no son fiables');
      try {
        return placedGlyph(glyph).advanceWidth;
      } catch (error) {
        if (error instanceof BrokenCharstringError) {
          return error.advanceWidth * (glyphTransformOf(glyph)?.[0] ?? 1);
        }
        throw error;
      }
    },
    outline(glyph: number): Outline {
      if (!glyphIsValid(glyph)) return EMPTY_OUTLINE;
      return placedGlyph(glyph).outline;
    },
  };
}
