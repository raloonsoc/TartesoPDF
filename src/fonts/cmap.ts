import { ByteReader } from './byte-reader.ts';
import { FontError } from './font-error.ts';

export type CmapTable = {
  readonly platform: number;
  readonly encoding: number;
  glyphFor(code: number): number;
};

type GlyphLookup = (code: number) => number;

const CMAP_HEADER_SIZE = 4;
const ENCODING_RECORD_SIZE = 8;
const MAX_CMAP_RECORDS = 256;
const MAX_BMP_CODE = 0xffff;
const MAX_UNICODE_CODE = 0xffffffff;
const FORMAT0_HEADER_SIZE = 6;
const FORMAT0_CODES = 256;
const FORMAT4_HEADER_SIZE = 14;
const FORMAT4_PAD_SIZE = 2;
const FORMAT4_SEGMENT_WORDS = 4;
const FORMAT6_HEADER_SIZE = 10;
const FORMAT12_HEADER_SIZE = 16;
const FORMAT12_GROUP_SIZE = 12;
const WORD_SIZE = 2;
const GLYPH_MASK = 0xffff;

function lookupArguments(code: number, maxCode: number): boolean {
  return Number.isInteger(code) && code >= 0 && code <= maxCode;
}

export function parseCmap(bytes: Uint8Array, glyphCount: number): readonly CmapTable[] {
  try {
    const reader = new ByteReader(bytes);
    if (reader.u16At(0) !== 0) return [];
    const numTables = reader.u16At(2);
    const availableRecords = Math.max(
      0,
      Math.floor((bytes.length - CMAP_HEADER_SIZE) / ENCODING_RECORD_SIZE),
    );
    const recordCount = Math.min(numTables, availableRecords, MAX_CMAP_RECORDS);
    const tables: CmapTable[] = [];
    for (let index = 0; index < recordCount; index++) {
      const recordOffset = CMAP_HEADER_SIZE + index * ENCODING_RECORD_SIZE;
      const platform = reader.u16At(recordOffset);
      const encoding = reader.u16At(recordOffset + 2);
      const subtableOffset = reader.u32At(recordOffset + 4);
      const table = parseSubtable(reader, subtableOffset, platform, encoding, glyphCount);
      if (table !== undefined) tables.push(table);
    }
    return tables;
  } catch (error) {
    if (error instanceof FontError) return [];
    throw error;
  }
}

function parseSubtable(
  reader: ByteReader,
  offset: number,
  platform: number,
  encoding: number,
  glyphCount: number,
): CmapTable | undefined {
  try {
    const format = reader.u16At(offset);
    let glyphFor: GlyphLookup | undefined;
    switch (format) {
      case 0:
        glyphFor = parseFormat0(reader, offset, glyphCount);
        break;
      case 4:
        glyphFor = parseFormat4(reader, offset, glyphCount);
        break;
      case 6:
        glyphFor = parseFormat6(reader, offset, glyphCount);
        break;
      case 12:
        glyphFor = parseFormat12(reader, offset, glyphCount);
        break;
      default:
        return undefined;
    }
    if (glyphFor === undefined) return undefined;
    return { platform, encoding, glyphFor };
  } catch (error) {
    if (error instanceof FontError) return undefined;
    throw error;
  }
}

function parseFormat0(
  reader: ByteReader,
  offset: number,
  glyphCount: number,
): GlyphLookup | undefined {
  const arrayStart = offset + FORMAT0_HEADER_SIZE;
  reader.checkRange(arrayStart, FORMAT0_CODES);
  return (code: number): number => {
    if (!Number.isInteger(code) || code < 0 || code >= FORMAT0_CODES) return 0;
    const glyph = reader.u8At(arrayStart + code);
    return glyph < glyphCount ? glyph : 0;
  };
}

type SegmentTable = {
  readonly reader: ByteReader;
  readonly endCodeStart: number;
  readonly startCodeStart: number;
  readonly segCount: number;
};

function hasSortedSegments({ reader, endCodeStart, segCount }: SegmentTable): boolean {
  for (let index = 1; index < segCount; index++) {
    const offset = endCodeStart + index * WORD_SIZE;
    if (reader.u16At(offset) < reader.u16At(offset - WORD_SIZE)) return false;
  }
  return true;
}

function searchSegment(segments: SegmentTable, code: number): number | undefined {
  const { reader, endCodeStart, segCount } = segments;
  let low = 0;
  let high = segCount;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (reader.u16At(endCodeStart + middle * WORD_SIZE) < code) low = middle + 1;
    else high = middle;
  }
  return low < segCount ? low : undefined;
}

function scanSegments(segments: SegmentTable, code: number): number | undefined {
  const { reader, endCodeStart, startCodeStart, segCount } = segments;
  for (let index = 0; index < segCount; index++) {
    const offset = index * WORD_SIZE;
    const containsCode =
      reader.u16At(startCodeStart + offset) <= code && reader.u16At(endCodeStart + offset) >= code;
    if (containsCode) return index;
  }
  return undefined;
}

function parseFormat4(
  reader: ByteReader,
  offset: number,
  glyphCount: number,
): GlyphLookup | undefined {
  const segCountX2 = reader.u16At(offset + 6);
  if (segCountX2 === 0 || (segCountX2 & 1) !== 0) return undefined;
  const segCount = segCountX2 / WORD_SIZE;
  const endCodeStart = offset + FORMAT4_HEADER_SIZE;
  const padOffset = endCodeStart + segCount * WORD_SIZE;
  const startCodeStart = padOffset + FORMAT4_PAD_SIZE;
  const idDeltaStart = startCodeStart + segCount * WORD_SIZE;
  const idRangeOffsetStart = idDeltaStart + segCount * WORD_SIZE;
  const arraysLength = segCount * WORD_SIZE * FORMAT4_SEGMENT_WORDS + FORMAT4_PAD_SIZE;
  reader.checkRange(endCodeStart, arraysLength);
  const segments: SegmentTable = { reader, endCodeStart, startCodeStart, segCount };
  const findSegment = hasSortedSegments(segments) ? searchSegment : scanSegments;
  return (code: number): number => {
    if (!lookupArguments(code, MAX_BMP_CODE)) return 0;
    const found = findSegment(segments, code);
    if (found === undefined) return 0;
    const entryOffset = found * WORD_SIZE;
    const start = reader.u16At(startCodeStart + entryOffset);
    if (code < start) return 0;
    const rangeOffset = reader.u16At(idRangeOffsetStart + entryOffset);
    let glyph: number;
    if (rangeOffset === 0) {
      const delta = reader.i16At(idDeltaStart + entryOffset);
      glyph = (code + delta) & GLYPH_MASK;
    } else {
      const address = idRangeOffsetStart + entryOffset + rangeOffset + (code - start) * WORD_SIZE;
      if (address < 0 || address + WORD_SIZE > reader.length) return 0;
      glyph = reader.u16At(address);
      if (glyph === 0) return 0;
      const delta = reader.i16At(idDeltaStart + entryOffset);
      glyph = (glyph + delta) & GLYPH_MASK;
    }
    return glyph < glyphCount ? glyph : 0;
  };
}

function parseFormat6(
  reader: ByteReader,
  offset: number,
  glyphCount: number,
): GlyphLookup | undefined {
  const firstCode = reader.u16At(offset + 6);
  const entryCount = reader.u16At(offset + 8);
  const arrayStart = offset + FORMAT6_HEADER_SIZE;
  reader.checkRange(arrayStart, entryCount * WORD_SIZE);
  return (code: number): number => {
    if (!lookupArguments(code, MAX_BMP_CODE)) return 0;
    if (code < firstCode || code >= firstCode + entryCount) return 0;
    const glyph = reader.u16At(arrayStart + (code - firstCode) * WORD_SIZE);
    return glyph < glyphCount ? glyph : 0;
  };
}

function parseFormat12(
  reader: ByteReader,
  offset: number,
  glyphCount: number,
): GlyphLookup | undefined {
  reader.checkRange(offset, FORMAT12_HEADER_SIZE);
  const declaredLength = reader.u32At(offset + 4);
  const declaredGroups = reader.u32At(offset + 12);
  const groupsStart = offset + FORMAT12_HEADER_SIZE;
  const declaredEnd = offset + declaredLength;
  const neededEnd = groupsStart + declaredGroups * FORMAT12_GROUP_SIZE;
  let dataEnd = reader.length;
  if (declaredLength >= FORMAT12_HEADER_SIZE && declaredEnd <= reader.length) {
    dataEnd = declaredEnd;
    if (declaredGroups > 0 && neededEnd <= reader.length && neededEnd > dataEnd) {
      dataEnd = neededEnd;
    }
  }
  const availableGroups = Math.floor(Math.max(0, dataEnd - groupsStart) / FORMAT12_GROUP_SIZE);
  const groupCount = Math.min(declaredGroups, availableGroups);
  return (code: number): number => {
    if (!lookupArguments(code, MAX_UNICODE_CODE)) return 0;
    let low = 0;
    let high = groupCount - 1;
    let found = -1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const groupOffset = groupsStart + middle * FORMAT12_GROUP_SIZE;
      const end = reader.u32At(groupOffset + 4);
      if (end < code) {
        low = middle + 1;
      } else {
        found = middle;
        high = middle - 1;
      }
    }
    if (found < 0) return 0;
    const groupOffset = groupsStart + found * FORMAT12_GROUP_SIZE;
    const start = reader.u32At(groupOffset);
    if (code < start) return 0;
    const startGlyph = reader.u32At(groupOffset + 8);
    const glyph = startGlyph + (code - start);
    return glyph < glyphCount ? glyph : 0;
  };
}
