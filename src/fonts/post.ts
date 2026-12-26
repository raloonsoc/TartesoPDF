import { ByteReader } from './byte-reader.ts';
import { FontError } from './font-error.ts';
import { MAC_STANDARD_GLYPH_NAMES_DATA } from './post-standard-names.ts';

type GlyphNames = ReadonlyMap<string, number>;

const POST_HEADER_SIZE = 32;
const POST_VERSION_1 = 0x00010000;
const POST_VERSION_2 = 0x00020000;
const POST_VERSION_3 = 0x00030000;
const STANDARD_NAME_COUNT = 258;
const CUSTOM_NAME_BASE = 258;
const INDEX_SIZE = 2;
const NAME_LENGTH_SIZE = 1;
const MAX_NAME_LENGTH = 255;

let standardNames: readonly string[] | undefined;

function loadStandardNames(): readonly string[] {
  if (standardNames !== undefined) return standardNames;
  const names = MAC_STANDARD_GLYPH_NAMES_DATA.trim().split(/\s+/);
  if (names.length !== STANDARD_NAME_COUNT) {
    throw new FontError(
      `La tabla de nombres estándar de Macintosh tiene ${names.length} nombres en vez de ${STANDARD_NAME_COUNT}`,
    );
  }
  standardNames = names;
  return names;
}

function addName(names: Map<string, number>, name: string | undefined, glyph: number): void {
  if (name === undefined || name.length === 0) return;
  if (!names.has(name)) names.set(name, glyph);
}

function readFormat1(glyphCount: number): GlyphNames {
  const names = new Map<string, number>();
  const standard = loadStandardNames();
  const count = Math.min(glyphCount, STANDARD_NAME_COUNT);
  for (let glyph = 0; glyph < count; glyph++) {
    addName(names, standard[glyph], glyph);
  }
  return names;
}

function decodeAscii(reader: ByteReader, start: number, length: number): string {
  let text = '';
  for (let index = 0; index < length; index++) {
    text += String.fromCharCode(reader.u8At(start + index));
  }
  return text;
}

function readFormat2(reader: ByteReader, glyphCount: number): GlyphNames {
  reader.checkRange(POST_HEADER_SIZE, INDEX_SIZE);
  const postGlyphCount = reader.u16At(POST_HEADER_SIZE);
  const indicesStart = POST_HEADER_SIZE + INDEX_SIZE;
  reader.checkRange(indicesStart, postGlyphCount * INDEX_SIZE);
  const count = Math.min(glyphCount, postGlyphCount);
  let maxCustomIndex = -1;
  for (let glyph = 0; glyph < count; glyph++) {
    const nameIndex = reader.u16At(indicesStart + glyph * INDEX_SIZE);
    if (nameIndex >= CUSTOM_NAME_BASE) {
      const customIndex = nameIndex - CUSTOM_NAME_BASE;
      if (customIndex > maxCustomIndex) maxCustomIndex = customIndex;
    }
  }
  const customNames: string[] = [];
  if (maxCustomIndex >= 0) {
    let cursor = indicesStart + postGlyphCount * INDEX_SIZE;
    for (let index = 0; index <= maxCustomIndex; index++) {
      reader.checkRange(cursor, NAME_LENGTH_SIZE);
      const length = reader.u8At(cursor);
      if (length > MAX_NAME_LENGTH) {
        throw new FontError(`Nombre post demasiado largo: ${length}`);
      }
      cursor += NAME_LENGTH_SIZE;
      reader.checkRange(cursor, length);
      customNames.push(decodeAscii(reader, cursor, length));
      cursor += length;
    }
  }
  const names = new Map<string, number>();
  const standard = loadStandardNames();
  for (let glyph = 0; glyph < count; glyph++) {
    const nameIndex = reader.u16At(indicesStart + glyph * INDEX_SIZE);
    if (nameIndex < CUSTOM_NAME_BASE) {
      addName(names, standard[nameIndex], glyph);
    } else {
      addName(names, customNames[nameIndex - CUSTOM_NAME_BASE], glyph);
    }
  }
  return names;
}

function readPost(bytes: Uint8Array, glyphCount: number): GlyphNames {
  if (bytes.length < POST_HEADER_SIZE) {
    throw new FontError(`La tabla post está truncada: ${bytes.length} bytes`);
  }
  const reader = new ByteReader(bytes);
  const version = reader.u32At(0);
  if (version === POST_VERSION_3) return new Map();
  if (version === POST_VERSION_1) return readFormat1(glyphCount);
  if (version === POST_VERSION_2) return readFormat2(reader, glyphCount);
  return new Map();
}

export function parsePost(bytes: Uint8Array, glyphCount: number): GlyphNames {
  try {
    return readPost(bytes, glyphCount);
  } catch (error) {
    if (error instanceof FontError) return new Map();
    throw error;
  }
}
