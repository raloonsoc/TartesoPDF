import { ByteReader } from './byte-reader.ts';
import { parseCmap } from './cmap.ts';
import type { CmapTable } from './cmap.ts';
import { FontError } from './font-error.ts';
import { GlyphOutlineReader, type LocaFormat } from './glyf.ts';
import { parseHorizontalMetrics } from './hmtx.ts';
import type { Outline } from './outline.ts';
import { parsePost } from './post.ts';
import { readSfntTables } from './sfnt.ts';

export type { CmapTable };

export type TrueTypeFont = {
  readonly unitsPerEm: number;
  readonly glyphCount: number;
  readonly cmaps: readonly CmapTable[];
  glyphForName(name: string): number | undefined;
  advanceWidth(glyph: number): number;
  outline(glyph: number): Outline;
};

const HEAD_MIN_LENGTH = 54;
const HEAD_UNITS_PER_EM_OFFSET = 18;
const HEAD_INDEX_TO_LOC_FORMAT_OFFSET = 50;
const MAXP_MIN_LENGTH = 6;
const MAXP_NUM_GLYPHS_OFFSET = 4;
const MIN_UNITS_PER_EM = 16;
const MAX_UNITS_PER_EM = 16384;
const SHORT_LOCA_ENTRY_SIZE = 2;
const LONG_LOCA_ENTRY_SIZE = 4;
const SHORT_LOCA_FORMAT = 0;
const LONG_LOCA_FORMAT = 1;

function requiredTable(tables: ReadonlyMap<string, Uint8Array>, tag: string): Uint8Array {
  const table = tables.get(tag);
  if (table === undefined) throw new FontError(`Falta la tabla obligatoria «${tag}»`);
  return table;
}

function parseHead(head: Uint8Array): { unitsPerEm: number; locaFormat: LocaFormat } {
  if (head.length < HEAD_MIN_LENGTH) {
    throw new FontError(
      `La tabla head está truncada: ${head.length} bytes, se necesitan ${HEAD_MIN_LENGTH}`,
    );
  }
  const reader = new ByteReader(head);
  const unitsPerEm = reader.u16At(HEAD_UNITS_PER_EM_OFFSET);
  if (unitsPerEm < MIN_UNITS_PER_EM || unitsPerEm > MAX_UNITS_PER_EM) {
    throw new FontError(
      `La tabla head declara unitsPerEm=${unitsPerEm}, fuera del rango ${MIN_UNITS_PER_EM}..${MAX_UNITS_PER_EM}`,
    );
  }
  const locaFormat = reader.i16At(HEAD_INDEX_TO_LOC_FORMAT_OFFSET);
  if (locaFormat === SHORT_LOCA_FORMAT) return { unitsPerEm, locaFormat: 'short' };
  if (locaFormat === LONG_LOCA_FORMAT) return { unitsPerEm, locaFormat: 'long' };
  throw new FontError(`La tabla head declara un formato de loca desconocido: ${locaFormat}`);
}

function parseMaxpGlyphs(maxp: Uint8Array): number {
  if (maxp.length < MAXP_MIN_LENGTH) {
    throw new FontError(
      `La tabla maxp está truncada: ${maxp.length} bytes, se necesitan ${MAXP_MIN_LENGTH}`,
    );
  }
  return new ByteReader(maxp).u16At(MAXP_NUM_GLYPHS_OFFSET);
}

function locaEntrySize(format: LocaFormat): number {
  return format === 'long' ? LONG_LOCA_ENTRY_SIZE : SHORT_LOCA_ENTRY_SIZE;
}

export function parseTrueType(bytes: Uint8Array): TrueTypeFont {
  const tables = readSfntTables(bytes);
  const head = requiredTable(tables, 'head');
  const maxp = requiredTable(tables, 'maxp');
  const loca = requiredTable(tables, 'loca');
  const glyf = requiredTable(tables, 'glyf');
  const { unitsPerEm, locaFormat } = parseHead(head);
  const maxpGlyphs = parseMaxpGlyphs(maxp);
  const locaEntries = Math.floor(loca.length / locaEntrySize(locaFormat));
  const locaGlyphs = Math.max(0, locaEntries - 1);
  const glyphCount = Math.min(maxpGlyphs, locaGlyphs);
  const cmapBytes = tables.get('cmap');
  const cmaps: readonly CmapTable[] =
    cmapBytes === undefined ? [] : parseCmap(cmapBytes, glyphCount);
  const postBytes = tables.get('post');
  let names: ReadonlyMap<string, number> | undefined;
  const advanceWidths = parseHorizontalMetrics(tables.get('hhea'), tables.get('hmtx'), glyphCount);
  const glyphs = new GlyphOutlineReader(loca, glyf, locaFormat, glyphCount);
  return {
    unitsPerEm,
    glyphCount,
    cmaps,
    glyphForName(name: string): number | undefined {
      if (postBytes === undefined) return undefined;
      names ??= parsePost(postBytes, glyphCount);
      return names.get(name);
    },
    advanceWidth(glyph: number): number {
      return advanceWidths(glyph);
    },
    outline(glyph: number): Outline {
      return glyphs.outline(glyph);
    },
  };
}
