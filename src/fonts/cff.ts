import { readCffCharset, readCffEncoding } from './cff-encoding.ts';
import { type CffDict, dictNumber, dictOperands, parseDict, parseIndex } from './cff-index.ts';
import { baseEncoding } from './encodings.ts';
import { FontError } from './font-error.ts';
import type { Outline } from './outline.ts';
import type { OutlineFont } from './outline-font.ts';
import { readOpenTypeCffTable } from './sfnt.ts';
import { runType2Charstring, type Type2Context } from './type-2-charstring.ts';

const HEADER_MIN_SIZE = 4;
const CFF_MAJOR = 1;
const MAX_GLYPHS = 65_535;
const TOP_CHARSET = 15;
const TOP_ENCODING = 16;
const TOP_CHARSTRINGS = 17;
const TOP_PRIVATE = 18;
const TOP_FONT_MATRIX = 1207;
const TOP_CHARSTRING_TYPE = 1206;
const TOP_ROS = 1230;
const PRIVATE_SUBRS = 19;
const PRIVATE_DEFAULT_WIDTH = 20;
const PRIVATE_NOMINAL_WIDTH = 21;
const DEFAULT_UNITS_PER_EM = 1000;
const MIN_UNITS_PER_EM = 16;
const MAX_UNITS_PER_EM = 16_384;
const BYTE_LIMIT = 256;
const MAX_SEAC_DEPTH = 8;
const MAX_OUTLINE_VERBS = 200_000;
const OTTO_BYTES = [0x4f, 0x54, 0x54, 0x4f] as const;
const EMPTY_OUTLINE: Outline = { verbs: new Uint8Array(0), points: new Float64Array(0) };

type GlyphResult = {
  readonly outline: Outline;
  readonly advanceWidth: number;
};

type CffData = {
  readonly charStrings: readonly Uint8Array[];
  readonly localSubrs: readonly Uint8Array[];
  readonly globalSubrs: readonly Uint8Array[];
  readonly charsetNames: readonly (string | undefined)[];
  readonly nameToGlyph: ReadonlyMap<string, number>;
  readonly codeToGlyph: Int32Array;
  readonly defaultWidthX: number;
  readonly nominalWidthX: number;
  readonly unitsPerEm: number;
};

function requireOffset(dict: CffDict, key: number, label: string): number {
  const value = dictNumber(dict, key);
  if (value === undefined || !Number.isInteger(value) || value < 0) {
    throw new FontError(`La fuente CFF no declara un ${label} válido`);
  }
  return value;
}

function readPrivate(
  bytes: Uint8Array,
  top: CffDict,
): {
  defaultWidthX: number;
  nominalWidthX: number;
  localSubrs: readonly Uint8Array[];
} {
  const privateOperands = dictOperands(top, TOP_PRIVATE);
  if (privateOperands === undefined) {
    return { defaultWidthX: 0, nominalWidthX: 0, localSubrs: [] };
  }
  if (privateOperands.length < 2) {
    throw new FontError('La entrada Private del Dict CFF necesita tamaño y desplazamiento');
  }
  const size = privateOperands[privateOperands.length - 2] ?? 0;
  const offset = privateOperands[privateOperands.length - 1] ?? 0;
  if (
    !Number.isInteger(size) ||
    !Number.isInteger(offset) ||
    size < 0 ||
    offset < 0 ||
    offset + size > bytes.length
  ) {
    throw new FontError('La entrada Private del Dict CFF se sale del fichero');
  }
  if (size === 0) return { defaultWidthX: 0, nominalWidthX: 0, localSubrs: [] };
  const privateDict = parseDict(bytes.subarray(offset, offset + size));
  const defaultWidthX = dictNumber(privateDict, PRIVATE_DEFAULT_WIDTH) ?? 0;
  const nominalWidthX = dictNumber(privateDict, PRIVATE_NOMINAL_WIDTH) ?? 0;
  const subrsOffset = dictNumber(privateDict, PRIVATE_SUBRS);
  let localSubrs: readonly Uint8Array[] = [];
  if (subrsOffset !== undefined) {
    if (!Number.isInteger(subrsOffset) || subrsOffset < 0) {
      throw new FontError('La entrada Subrs de la Private DICT CFF no es válida');
    }
    const absolute = offset + subrsOffset;
    if (absolute >= bytes.length) throw new FontError('Los Subrs locales CFF se salen del fichero');
    localSubrs = parseIndex(bytes, absolute).entries;
  }
  return { defaultWidthX, nominalWidthX, localSubrs };
}

function parseFontMatrix(top: CffDict): number {
  const matrix = dictOperands(top, TOP_FONT_MATRIX);
  if (matrix === undefined || matrix.length < 6) return DEFAULT_UNITS_PER_EM;
  const scale = matrix[0];
  if (scale === undefined || !Number.isFinite(scale) || scale === 0) return DEFAULT_UNITS_PER_EM;
  const units = Math.round(1 / Math.abs(scale));
  if (units < MIN_UNITS_PER_EM || units > MAX_UNITS_PER_EM) return DEFAULT_UNITS_PER_EM;
  return units;
}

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
  let cursor = headerSize;
  const namesIndex = parseIndex(bytes, cursor);
  cursor = namesIndex.next;
  const topIndex = parseIndex(bytes, cursor);
  cursor = topIndex.next;
  const stringIndex = parseIndex(bytes, cursor);
  cursor = stringIndex.next;
  const globalSubrs = parseIndex(bytes, cursor).entries;
  if (topIndex.entries.length === 0) throw new FontError('La fuente CFF no tiene Top DICT');
  const topBytes = topIndex.entries[0];
  if (topBytes === undefined) throw new FontError('La fuente CFF no tiene Top DICT');
  const top = parseDict(topBytes);
  if (top.has(TOP_ROS)) throw new FontError('Las fuentes CFF CID-keyed no están admitidas');
  const charstringType = dictNumber(top, TOP_CHARSTRING_TYPE) ?? 2;
  if (charstringType !== 2) {
    throw new FontError(`CharstringType CFF no admitido: ${charstringType}`);
  }
  const charStringsOffset = requireOffset(top, TOP_CHARSTRINGS, 'CharStrings');
  if (charStringsOffset >= bytes.length)
    throw new FontError('Los CharStrings CFF se salen del fichero');
  const charStrings = parseIndex(bytes, charStringsOffset).entries;
  if (charStrings.length === 0 || charStrings.length > MAX_GLYPHS) {
    throw new FontError(`La fuente CFF tiene un número de glifos inválido: ${charStrings.length}`);
  }
  const charset = readCffCharset(
    bytes,
    dictNumber(top, TOP_CHARSET) ?? 0,
    charStrings.length,
    stringIndex.entries,
  );
  const codeToGlyph = readCffEncoding(bytes, dictNumber(top, TOP_ENCODING) ?? 0, charset);
  const privateData = readPrivate(bytes, top);
  return {
    charStrings,
    localSubrs: privateData.localSubrs,
    globalSubrs,
    charsetNames: charset.names,
    nameToGlyph: charset.nameToGlyph,
    codeToGlyph,
    defaultWidthX: privateData.defaultWidthX,
    nominalWidthX: privateData.nominalWidthX,
    unitsPerEm: parseFontMatrix(top),
  };
}

function hasOttoHeader(bytes: Uint8Array): boolean {
  if (bytes.length < OTTO_BYTES.length) return false;
  for (let index = 0; index < OTTO_BYTES.length; index++) {
    if (bytes[index] !== OTTO_BYTES[index]) return false;
  }
  return true;
}

export function parseCff(input: Uint8Array): OutlineFont {
  const bytes = hasOttoHeader(input) ? readOpenTypeCffTable(input) : input;
  const data = parseCffData(bytes);
  const cache = new Map<number, GlyphResult>();
  const activeGlyphs = new Set<number>();
  const standard = baseEncoding('StandardEncoding');

  function glyphForStandardCode(code: number): number | undefined {
    const name = standard[code];
    if (name === undefined) return undefined;
    return data.nameToGlyph.get(name);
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
    activeGlyphs.add(glyph);
    try {
      const context: Type2Context = {
        localSubrs: data.localSubrs,
        globalSubrs: data.globalSubrs,
        defaultWidthX: data.defaultWidthX,
        nominalWidthX: data.nominalWidthX,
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
    glyphForName(name: string): number | undefined {
      return data.nameToGlyph.get(name);
    },
    glyphForEncodingCode(code: number): number {
      if (!Number.isInteger(code) || code < 0 || code >= BYTE_LIMIT) return 0;
      return data.codeToGlyph[code] ?? 0;
    },
    encodingNameForCode(code: number): string | undefined {
      if (!Number.isInteger(code) || code < 0 || code >= BYTE_LIMIT) return undefined;
      const glyph = data.codeToGlyph[code] ?? 0;
      if (glyph <= 0) return undefined;
      return data.charsetNames[glyph];
    },
    glyphName(glyph: number): string | undefined {
      if (!glyphIsValid(glyph)) return undefined;
      return data.charsetNames[glyph];
    },
    advanceWidth(glyph: number): number {
      if (!glyphIsValid(glyph)) return 0;
      return runGlyph(glyph, 0).advanceWidth;
    },
    outline(glyph: number): Outline {
      if (!glyphIsValid(glyph)) return EMPTY_OUTLINE;
      return runGlyph(glyph, 0).outline;
    },
  };
}
