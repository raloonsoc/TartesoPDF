import { ByteReader } from './byte-reader.ts';
import { parseCmap } from './cmap.ts';
import type { CmapTable } from './cmap.ts';
import { FontError } from './font-error.ts';
import { GlyphOutlineReader, type LocaFormat } from './glyf.ts';
import { parseHorizontalMetrics } from './hmtx.ts';
import type { Outline } from './outline.ts';
import { parsePost } from './post.ts';
import { readSfntTables, type SfntTables } from './sfnt.ts';

export type { CmapTable };

export type TrueTypeFont = {
  readonly unitsPerEm: number;
  readonly glyphCount: number;
  readonly cmaps: readonly CmapTable[];
  readonly hasMetrics: boolean;
  glyphForName(name: string): number | undefined;
  advanceWidth(glyph: number): number;
  outline(glyph: number): Outline;
};

const HEAD_MIN_LENGTH = 54;
const HEAD_UNITS_PER_EM_OFFSET = 18;
const HEAD_INDEX_TO_LOC_FORMAT_OFFSET = 50;
const MAXP_MIN_LENGTH = 6;
const MAXP_NUM_GLYPHS_OFFSET = 4;
const MAX_GLYPHS = 65_535;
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

function parseHead(head: Uint8Array): { unitsPerEm: number; locaFormat: LocaFormat | undefined } {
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
  return { unitsPerEm, locaFormat: undefined };
}

function parseMaxpGlyphs(maxp: Uint8Array | undefined): number | undefined {
  if (maxp === undefined || maxp.length < MAXP_MIN_LENGTH) return undefined;
  return new ByteReader(maxp).u16At(MAXP_NUM_GLYPHS_OFFSET);
}

function locaEntrySize(format: LocaFormat): number {
  return format === 'long' ? LONG_LOCA_ENTRY_SIZE : SHORT_LOCA_ENTRY_SIZE;
}

function looksLikeLongLoca(loca: Uint8Array, glyfLength: number): boolean {
  if (loca.length % LONG_LOCA_ENTRY_SIZE !== 0) return false;
  const reader = new ByteReader(loca);
  let previous = 0;
  for (let offset = 0; offset < loca.length; offset += LONG_LOCA_ENTRY_SIZE) {
    const value = reader.u32At(offset);
    if (value < previous || value > glyfLength) return false;
    previous = value;
  }
  return true;
}

function deduceLocaFormat(
  loca: Uint8Array,
  glyfLength: number,
  declaredGlyphs: number | undefined,
): LocaFormat {
  if (declaredGlyphs === undefined) {
    return looksLikeLongLoca(loca, glyfLength) ? 'long' : 'short';
  }
  return loca.length >= (declaredGlyphs + 1) * LONG_LOCA_ENTRY_SIZE ? 'long' : 'short';
}

function countGlyphs(locaEntries: number, declaredGlyphs: number | undefined): number {
  const complete = Math.min(Math.max(0, locaEntries - 1), MAX_GLYPHS);
  if (declaredGlyphs === undefined) return complete;
  if (declaredGlyphs === locaEntries) return declaredGlyphs;
  return Math.min(declaredGlyphs, complete);
}

export function parseTrueType(bytes: Uint8Array): TrueTypeFont {
  return parseTrueTypeTables(readSfntTables(bytes));
}

export function parseTrueTypeTables(tables: SfntTables): TrueTypeFont {
  if (!tables.has('glyf') && tables.has('CFF ')) {
    throw new FontError('La fuente usa contornos CFF (OTTO) y no tiene tabla glyf');
  }
  const head = requiredTable(tables, 'head');
  const loca = requiredTable(tables, 'loca');
  const glyf = requiredTable(tables, 'glyf');
  const { unitsPerEm, locaFormat: declaredFormat } = parseHead(head);
  const declaredGlyphs = parseMaxpGlyphs(tables.get('maxp'));
  const locaFormat = declaredFormat ?? deduceLocaFormat(loca, glyf.length, declaredGlyphs);
  const locaEntries = Math.floor(loca.length / locaEntrySize(locaFormat));
  const readableGlyphs = countGlyphs(locaEntries, declaredGlyphs);
  const glyphCount = declaredGlyphs ?? readableGlyphs;
  const cmapBytes = tables.get('cmap');
  const cmaps: readonly CmapTable[] =
    cmapBytes === undefined ? [] : parseCmap(cmapBytes, glyphCount);
  const postBytes = tables.get('post');
  let names: ReadonlyMap<string, number> | undefined;
  const advanceWidths = parseHorizontalMetrics(tables.get('hhea'), tables.get('hmtx'), glyphCount);
  const glyphs = new GlyphOutlineReader(loca, glyf, locaFormat, readableGlyphs);
  const truncated = readableGlyphs < glyphCount;
  if (
    readableGlyphs === 0 ||
    (truncated && !glyphs.hasDataFrom(1)) ||
    (glyf.length > 0 && !glyphs.hasDataFrom(0))
  ) {
    throw new FontError('La tabla loca no da acceso a ningún contorno');
  }
  return {
    unitsPerEm,
    glyphCount,
    cmaps,
    hasMetrics: advanceWidths !== undefined,
    glyphForName(name: string): number | undefined {
      if (postBytes === undefined) return undefined;
      names ??= parsePost(postBytes, glyphCount);
      return names.get(name);
    },
    advanceWidth(glyph: number): number {
      return advanceWidths?.(glyph) ?? 0;
    },
    outline(glyph: number): Outline {
      if (glyph >= readableGlyphs && glyph < glyphCount) {
        throw new FontError(`El glifo ${glyph} no tiene entrada en la tabla loca`);
      }
      return glyphs.outline(glyph);
    },
  };
}
