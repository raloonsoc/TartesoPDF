import {
  identityCffCharset,
  identitySids,
  readCffCharset,
  readCffCidCharset,
  readCffEncoding,
} from './cff-encoding.ts';
import {
  type CffDict,
  dictNumber,
  dictOperands,
  parseDict,
  parseIndex,
  readU16,
} from './cff-index.ts';
import { baseEncoding } from './encodings.ts';
import { FontError } from './font-error.ts';
import type { Outline } from './outline.ts';
import type { OutlineFont } from './outline-font.ts';
import { readSfntTables } from './sfnt.ts';
import { runType2Charstring, type Type2Context } from './type-2-charstring.ts';

const HEADER_MIN_SIZE = 4;
const CFF_MAJOR = 1;
const MAX_GLYPHS = 65_535;
const MAX_FONT_DICTS = 256;
const TOP_CHARSET = 15;
const TOP_ENCODING = 16;
const TOP_CHARSTRINGS = 17;
const TOP_PRIVATE = 18;
const TOP_FONT_MATRIX = 1207;
const TOP_CHARSTRING_TYPE = 1206;
const TOP_ROS = 1230;
const TOP_FDARRAY = 1236;
const TOP_FDSELECT = 1237;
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
const FD_SELECT_FORMAT_0 = 0;
const FD_SELECT_FORMAT_3 = 3;

type GlyphResult = {
  readonly outline: Outline;
  readonly advanceWidth: number;
};

type CffFontDict = {
  readonly localSubrs: readonly Uint8Array[];
  readonly defaultWidthX: number;
  readonly nominalWidthX: number;
};

type CffData = {
  readonly charStrings: readonly Uint8Array[];
  readonly fonts: readonly CffFontDict[];
  readonly fdSelect: Uint16Array | undefined;
  readonly globalSubrs: readonly Uint8Array[];
  readonly charsetNames: readonly (string | undefined)[];
  readonly nameToGlyph: ReadonlyMap<string, number>;
  readonly codeToGlyph: Int32Array;
  readonly cidToGlyph: ReadonlyMap<number, number> | undefined;
  readonly unitsPerEm: number;
  readonly damage: readonly string[];
};

const DEFAULT_FONT_DICT: CffFontDict = { defaultWidthX: 0, nominalWidthX: 0, localSubrs: [] };

function tolerate<T>(damage: string[], read: () => T, fallback: () => T): T {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof FontError)) throw error;
    damage.push(error.message);
    return fallback();
  }
}

function requireOffset(dict: CffDict, key: number, label: string): number {
  const value = dictNumber(dict, key);
  if (value === undefined || !Number.isInteger(value) || value < 0) {
    throw new FontError(`La fuente CFF no declara un ${label} válido`);
  }
  return value;
}

function readLocalSubrs(
  bytes: Uint8Array,
  offset: number,
  subrsOffset: number | undefined,
  damage: string[],
): readonly Uint8Array[] {
  if (subrsOffset === undefined) return [];
  return tolerate<readonly Uint8Array[]>(
    damage,
    () => {
      if (!Number.isInteger(subrsOffset) || subrsOffset < 0) {
        throw new FontError('La entrada Subrs de la Private DICT CFF no es válida');
      }
      return parseIndex(bytes, offset + subrsOffset, damage).entries;
    },
    () => [],
  );
}

function readPrivate(bytes: Uint8Array, top: CffDict, damage: string[]): CffFontDict {
  const privateOperands = dictOperands(top, TOP_PRIVATE);
  if (privateOperands === undefined) return DEFAULT_FONT_DICT;
  const size = privateOperands[privateOperands.length - 2];
  const offset = privateOperands[privateOperands.length - 1];
  if (
    size === undefined ||
    offset === undefined ||
    !Number.isInteger(size) ||
    !Number.isInteger(offset) ||
    size < 0 ||
    offset < 0 ||
    offset > bytes.length
  ) {
    damage.push('La entrada Private del Dict CFF no es válida');
    return DEFAULT_FONT_DICT;
  }
  if (offset + size > bytes.length) damage.push('La Private DICT CFF está truncada');
  if (size === 0) return DEFAULT_FONT_DICT;
  const privateDict = parseDict(bytes.subarray(offset, offset + size), damage);
  return {
    defaultWidthX: dictNumber(privateDict, PRIVATE_DEFAULT_WIDTH) ?? 0,
    nominalWidthX: dictNumber(privateDict, PRIVATE_NOMINAL_WIDTH) ?? 0,
    localSubrs: readLocalSubrs(bytes, offset, dictNumber(privateDict, PRIVATE_SUBRS), damage),
  };
}

function readFdSelect(
  bytes: Uint8Array,
  offset: number,
  glyphCount: number,
  fontDictCount: number,
): Uint16Array {
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) {
    throw new FontError('El FDSelect CFF apunta fuera del fichero');
  }
  const format = bytes[offset] ?? 0;
  const select = new Uint16Array(glyphCount);
  if (format === FD_SELECT_FORMAT_0) {
    if (offset + 1 + glyphCount > bytes.length) {
      throw new FontError('El FDSelect CFF formato 0 está truncado');
    }
    for (let glyph = 0; glyph < glyphCount; glyph++) {
      const fd = bytes[offset + 1 + glyph] ?? 0;
      if (fd >= fontDictCount) {
        throw new FontError(`El FDSelect CFF apunta a un Font DICT fuera de rango: ${fd}`);
      }
      select[glyph] = fd;
    }
    return select;
  }
  if (format !== FD_SELECT_FORMAT_3) {
    throw new FontError(`Formato FDSelect CFF desconocido: ${format}`);
  }
  if (offset + 3 > bytes.length) throw new FontError('El FDSelect CFF formato 3 está truncado');
  const rangeCount = readU16(bytes, offset + 1);
  if (rangeCount === 0) throw new FontError('El FDSelect CFF formato 3 no tiene rangos');
  const rangesStart = offset + 3;
  const sentinelOffset = rangesStart + rangeCount * 3;
  if (sentinelOffset + 2 > bytes.length) {
    throw new FontError('El FDSelect CFF formato 3 está truncado');
  }
  let nextFirst = 0;
  let currentFd = 0;
  for (let index = 0; index < rangeCount; index++) {
    const rangeOffset = rangesStart + index * 3;
    const first = readU16(bytes, rangeOffset);
    const fd = bytes[rangeOffset + 2] ?? 0;
    if (fd >= fontDictCount) {
      throw new FontError(`El FDSelect CFF apunta a un Font DICT fuera de rango: ${fd}`);
    }
    if (index === 0 && first !== 0) {
      throw new FontError('El FDSelect CFF formato 3 no empieza en el glifo 0');
    }
    if (first < nextFirst || first >= glyphCount) {
      throw new FontError('El FDSelect CFF formato 3 tiene rangos desordenados o fuera de rango');
    }
    if (index > 0) {
      for (let glyph = nextFirst; glyph < first; glyph++) select[glyph] = currentFd;
    }
    currentFd = fd;
    nextFirst = first;
  }
  const sentinel = readU16(bytes, sentinelOffset);
  if (sentinel !== glyphCount) {
    throw new FontError('El FDSelect CFF formato 3 tiene un centinela inválido');
  }
  for (let glyph = nextFirst; glyph < glyphCount; glyph++) select[glyph] = currentFd;
  return select;
}

function readCidFontDicts(bytes: Uint8Array, top: CffDict, damage: string[]): CffFontDict[] {
  const fdArrayOffset = requireOffset(top, TOP_FDARRAY, 'Font DICT INDEX');
  const fdArray = parseIndex(bytes, fdArrayOffset, damage).entries;
  if (fdArray.length === 0 || fdArray.length > MAX_FONT_DICTS) {
    throw new FontError(`La fuente CFF CID-keyed tiene un FDArray inválido: ${fdArray.length}`);
  }
  return fdArray.map((entry) => readPrivate(bytes, parseDict(entry, damage), damage));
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
  const unitsPerEm = parseFontMatrix(top);
  const charsetOffset = dictNumber(top, TOP_CHARSET) ?? 0;
  if (isCidKeyed) {
    const fonts = tolerate(
      damage,
      () => readCidFontDicts(bytes, top, damage),
      () => [DEFAULT_FONT_DICT],
    );
    const fdSelect = tolerate(
      damage,
      () => {
        const offset = requireOffset(top, TOP_FDSELECT, 'FDSelect');
        return readFdSelect(bytes, offset, charStrings.length, fonts.length);
      },
      () => new Uint16Array(charStrings.length),
    );
    const cids = tolerate(
      damage,
      () => readCffCidCharset(bytes, charsetOffset, charStrings.length),
      () => identitySids(charStrings.length),
    );
    const cidToGlyph = new Map<number, number>();
    for (let glyph = 0; glyph < cids.length; glyph++) {
      const cid = cids[glyph] ?? 0;
      if (!cidToGlyph.has(cid)) cidToGlyph.set(cid, glyph);
    }
    return {
      charStrings,
      fonts,
      fdSelect,
      globalSubrs,
      charsetNames: [],
      nameToGlyph: new Map(),
      codeToGlyph: new Int32Array(BYTE_LIMIT),
      cidToGlyph,
      unitsPerEm,
      damage,
    };
  }
  const charset = tolerate(
    damage,
    () => readCffCharset(bytes, charsetOffset, charStrings.length, stringIndex.entries),
    () => identityCffCharset(charStrings.length, stringIndex.entries),
  );
  const codeToGlyph = tolerate(
    damage,
    () => readCffEncoding(bytes, dictNumber(top, TOP_ENCODING) ?? 0, charset),
    () => readCffEncoding(bytes, 0, charset),
  );
  return {
    charStrings,
    fonts: [readPrivate(bytes, top, damage)],
    fdSelect: undefined,
    globalSubrs,
    charsetNames: charset.names,
    nameToGlyph: charset.nameToGlyph,
    codeToGlyph,
    cidToGlyph: undefined,
    unitsPerEm,
    damage,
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
  const bytes = hasOttoHeader(input) ? readSfntTables(input).get('CFF ') : input;
  if (bytes === undefined) throw new FontError("La fuente OpenType no contiene la tabla 'CFF '");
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
    glyphForName(name: string): number | undefined {
      return data.nameToGlyph.get(name);
    },
    glyphForEncodingCode(code: number): number {
      if (!Number.isInteger(code) || code < 0 || code >= BYTE_LIMIT) return 0;
      return data.codeToGlyph[code] ?? 0;
    },
    glyphForCid(cid: number): number | undefined {
      if (!Number.isInteger(cid) || cid < 0) return undefined;
      return data.cidToGlyph?.get(cid);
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
