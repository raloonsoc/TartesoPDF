import {
  CFF_EXPERT_ENCODING_DATA,
  CFF_EXPERT_SIDS,
  CFF_EXPERT_SUBSET_SIDS,
  CFF_ISO_ADOBE_SIDS,
} from './cff-charsets.ts';
import { readU16 } from './cff-index.ts';
import { CFF_STANDARD_STRINGS_DATA } from './cff-standard-strings.ts';
import { baseEncoding } from './encodings.ts';
import { FontError } from './font-error.ts';

export type CffCharsetData = {
  readonly names: readonly (string | undefined)[];
  readonly nameToGlyph: ReadonlyMap<string, number>;
  readonly sidToGlyph: ReadonlyMap<number, number>;
};

const STANDARD_ENCODING_ID = 0;
const EXPERT_ENCODING_ID = 1;
const ISO_ADOBE_CHARSET_ID = 0;
const EXPERT_CHARSET_ID = 1;
const EXPERT_SUBSET_CHARSET_ID = 2;
const CHARSET_FORMAT_0 = 0;
const CHARSET_FORMAT_1 = 1;
const CHARSET_FORMAT_2 = 2;
const ENCODING_FORMAT_0 = 0;
const ENCODING_FORMAT_1 = 1;
const SUPPLEMENT_FLAG = 0x80;
const BYTE_LIMIT = 256;
const MAX_SID = 65_535;

function decodeString(bytes: Uint8Array): string {
  let text = '';
  for (let index = 0; index < bytes.length; index++) {
    text += String.fromCharCode(bytes[index] ?? 0);
  }
  return text;
}

function standardStrings(): readonly string[] {
  return CFF_STANDARD_STRINGS_DATA.trim().split(/\s+/);
}

let expertEncodingNames: ReadonlyMap<number, string> | undefined;

function loadExpertEncoding(): ReadonlyMap<number, string> {
  if (expertEncodingNames !== undefined) return expertEncodingNames;
  const map = new Map<number, string>();
  for (const entry of CFF_EXPERT_ENCODING_DATA.trim().split(/\s+/)) {
    const separator = entry.indexOf(':');
    if (separator <= 0) continue;
    const code = Number.parseInt(entry.slice(0, separator), 10);
    const name = entry.slice(separator + 1);
    if (Number.isInteger(code) && name.length > 0) map.set(code, name);
  }
  expertEncodingNames = map;
  return map;
}

function charsetFromPredefined(id: number, glyphCount: number): number[] {
  let table: readonly number[];
  if (id === ISO_ADOBE_CHARSET_ID) table = CFF_ISO_ADOBE_SIDS;
  else if (id === EXPERT_CHARSET_ID) table = CFF_EXPERT_SIDS;
  else if (id === EXPERT_SUBSET_CHARSET_ID) table = CFF_EXPERT_SUBSET_SIDS;
  else throw new FontError(`Charset CFF predefinido desconocido: ${id}`);
  if (glyphCount - 1 > table.length) {
    throw new FontError(`El charset CFF predefinido ${id} no cubre ${glyphCount} glifos`);
  }
  const sids = new Array<number>(glyphCount);
  sids[0] = 0;
  for (let glyph = 1; glyph < glyphCount; glyph++) sids[glyph] = table[glyph - 1] ?? 0;
  return sids;
}

function readCustomCharsetValues(bytes: Uint8Array, offset: number, glyphCount: number): number[] {
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) {
    throw new FontError('El charset CFF apunta fuera del fichero');
  }
  const values = new Array<number>(glyphCount);
  values[0] = 0;
  const format = bytes[offset] ?? 0;
  let cursor = offset + 1;
  if (format === CHARSET_FORMAT_0) {
    if (cursor + (glyphCount - 1) * 2 > bytes.length) {
      throw new FontError('Charset CFF formato 0 truncado');
    }
    for (let glyph = 1; glyph < glyphCount; glyph++) {
      values[glyph] = readU16(bytes, cursor);
      cursor += 2;
    }
    return values;
  }
  if (format === CHARSET_FORMAT_1 || format === CHARSET_FORMAT_2) {
    let glyph = 1;
    while (glyph < glyphCount) {
      if (format === CHARSET_FORMAT_1) {
        if (cursor + 3 > bytes.length) throw new FontError('Charset CFF formato 1 truncado');
      } else if (cursor + 4 > bytes.length) {
        throw new FontError('Charset CFF formato 2 truncado');
      }
      const first = readU16(bytes, cursor);
      cursor += 2;
      let left: number;
      if (format === CHARSET_FORMAT_1) {
        left = bytes[cursor] ?? 0;
        cursor += 1;
      } else {
        left = readU16(bytes, cursor);
        cursor += 2;
      }
      for (let step = 0; step <= left && glyph < glyphCount; step++) {
        values[glyph] = first + step;
        glyph++;
      }
      if (first + left > MAX_SID) throw new FontError('Charset CFF con SID fuera de rango');
    }
    return values;
  }
  throw new FontError(`Formato de charset CFF desconocido: ${format}`);
}

function readCharsetOffset(bytes: Uint8Array, offset: number, glyphCount: number): number[] {
  if (offset === 0 || offset === 1 || offset === 2) {
    return charsetFromPredefined(offset, glyphCount);
  }
  return readCustomCharsetValues(bytes, offset, glyphCount);
}

export function readCffCidCharset(
  bytes: Uint8Array,
  offset: number,
  glyphCount: number,
): readonly number[] {
  if (offset === 0 || offset === 1 || offset === 2) {
    throw new FontError('Un charset CID-keyed no puede ser predefinido');
  }
  return readCustomCharsetValues(bytes, offset, glyphCount);
}

function buildCharsetNames(
  sids: readonly number[],
  strings: readonly string[],
): readonly (string | undefined)[] {
  const names = new Array<string | undefined>(sids.length);
  for (let glyph = 0; glyph < sids.length; glyph++) {
    const sid = sids[glyph] ?? -1;
    if (sid >= 0 && sid < strings.length) names[glyph] = strings[sid];
  }
  if (names[0] === undefined) names[0] = '.notdef';
  return names;
}

function buildNameMap(names: readonly (string | undefined)[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (let glyph = 0; glyph < names.length; glyph++) {
    const name = names[glyph];
    if (name !== undefined && name.length > 0 && !map.has(name)) map.set(name, glyph);
  }
  return map;
}

function buildSidMap(sids: readonly number[]): ReadonlyMap<number, number> {
  const map = new Map<number, number>();
  for (let glyph = 0; glyph < sids.length; glyph++) {
    const sid = sids[glyph];
    if (sid !== undefined && !map.has(sid)) map.set(sid, glyph);
  }
  return map;
}

function readEncoding(
  bytes: Uint8Array,
  offset: number,
  names: readonly (string | undefined)[],
  nameToGlyph: ReadonlyMap<string, number>,
  sidToGlyph: ReadonlyMap<number, number>,
): Int32Array {
  const codeToGlyph = new Int32Array(BYTE_LIMIT);
  const glyphCount = names.length;
  if (offset === STANDARD_ENCODING_ID) {
    const standard = baseEncoding('StandardEncoding');
    for (let code = 0; code < BYTE_LIMIT; code++) {
      const name = standard[code];
      if (name === undefined) continue;
      const glyph = nameToGlyph.get(name);
      if (glyph !== undefined) codeToGlyph[code] = glyph;
    }
    return codeToGlyph;
  }
  if (offset === EXPERT_ENCODING_ID) {
    for (const [code, name] of loadExpertEncoding()) {
      const glyph = nameToGlyph.get(name);
      if (glyph !== undefined) codeToGlyph[code] = glyph;
    }
    return codeToGlyph;
  }
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) {
    throw new FontError('La codificación CFF apunta fuera del fichero');
  }
  const rawFormat = bytes[offset] ?? 0;
  const hasSupplement = (rawFormat & SUPPLEMENT_FLAG) !== 0;
  const format = rawFormat & ~SUPPLEMENT_FLAG;
  let cursor = offset + 1;
  if (format === ENCODING_FORMAT_0) {
    if (cursor >= bytes.length) throw new FontError('Codificación CFF formato 0 truncada');
    const count = bytes[cursor] ?? 0;
    cursor++;
    if (cursor + count > bytes.length) throw new FontError('Codificación CFF formato 0 truncada');
    for (let index = 0; index < count; index++) {
      const glyph = index + 1;
      if (glyph >= glyphCount) break;
      const code = bytes[cursor] ?? 0;
      cursor++;
      codeToGlyph[code] = glyph;
    }
  } else if (format === ENCODING_FORMAT_1) {
    if (cursor >= bytes.length) throw new FontError('Codificación CFF formato 1 truncada');
    const rangeCount = bytes[cursor] ?? 0;
    cursor++;
    let glyph = 1;
    for (let range = 0; range < rangeCount; range++) {
      if (cursor + 2 > bytes.length) throw new FontError('Codificación CFF formato 1 truncada');
      const first = bytes[cursor] ?? 0;
      const left = bytes[cursor + 1] ?? 0;
      cursor += 2;
      for (let step = 0; step <= left; step++) {
        const code = first + step;
        if (code >= BYTE_LIMIT) throw new FontError('Código fuera de rango en la codificación CFF');
        if (glyph < glyphCount) codeToGlyph[code] = glyph;
        glyph++;
      }
    }
  } else {
    throw new FontError(`Formato de codificación CFF desconocido: ${format}`);
  }
  if (hasSupplement) {
    if (cursor >= bytes.length) throw new FontError('Suplemento de codificación CFF truncado');
    const count = bytes[cursor] ?? 0;
    cursor++;
    for (let index = 0; index < count; index++) {
      if (cursor + 3 > bytes.length) throw new FontError('Suplemento de codificación CFF truncado');
      const code = bytes[cursor] ?? 0;
      const sid = readU16(bytes, cursor + 1);
      cursor += 3;
      const glyph = sidToGlyph.get(sid);
      if (glyph !== undefined) codeToGlyph[code] = glyph;
    }
  }
  return codeToGlyph;
}

function describeCharset(
  sids: readonly number[],
  stringEntries: readonly Uint8Array[],
): CffCharsetData {
  const strings: string[] = [...standardStrings(), ...stringEntries.map(decodeString)];
  const names = buildCharsetNames(sids, strings);
  return { names, nameToGlyph: buildNameMap(names), sidToGlyph: buildSidMap(sids) };
}

export function readCffCharset(
  bytes: Uint8Array,
  offset: number,
  glyphCount: number,
  stringEntries: readonly Uint8Array[],
): CffCharsetData {
  return describeCharset(readCharsetOffset(bytes, offset, glyphCount), stringEntries);
}

export function identityCffCharset(
  glyphCount: number,
  stringEntries: readonly Uint8Array[],
): CffCharsetData {
  return describeCharset(identitySids(glyphCount), stringEntries);
}

export function identitySids(glyphCount: number): number[] {
  return Array.from({ length: glyphCount }, (_, glyph) => glyph);
}

export function readCffEncoding(
  bytes: Uint8Array,
  offset: number,
  charset: CffCharsetData,
): Int32Array {
  return readEncoding(bytes, offset, charset.names, charset.nameToGlyph, charset.sidToGlyph);
}
