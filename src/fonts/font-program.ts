import { ByteReader } from './byte-reader.ts';
import { parseCff } from './cff.ts';
import { type CmapTable, parseCmap } from './cmap.ts';
import { FontError } from './font-error.ts';
import { type AdvanceWidths, parseHorizontalMetrics } from './hmtx.ts';
import type { OutlineFont } from './outline-font.ts';
import { hasSfntSignature, readSfntTables } from './sfnt.ts';
import { parseTrueTypeTables, type TrueTypeFont } from './truetype.ts';
import { parseType1 } from './type1.ts';

export type FontProgram =
  | { readonly kind: 'truetype'; readonly font: TrueTypeFont }
  | {
      readonly kind: 'outline';
      readonly font: OutlineFont;
      readonly cmaps: readonly CmapTable[];
      readonly advances?: AdvanceWidths | undefined;
    };

const CFF_MAJOR = 1;
const CFF_MIN_HEADER_SIZE = 4;
const CFF_MAX_OFF_SIZE = 4;
const PFB_MARKER = 0x80;
const HEAD_UNITS_PER_EM_OFFSET = 18;

function hasCffSignature(bytes: Uint8Array): boolean {
  const [major, , headerSize = 0, offSize = 0] = bytes;
  return (
    major === CFF_MAJOR &&
    headerSize >= CFF_MIN_HEADER_SIZE &&
    offSize >= 1 &&
    offSize <= CFF_MAX_OFF_SIZE
  );
}

function hasType1Signature(bytes: Uint8Array): boolean {
  if (bytes[0] === PFB_MARKER) return true;
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes('eexec');
}

function withFallbackAdvances(font: OutlineFont, metrics: AdvanceWidths): OutlineFont {
  return {
    ...font,
    advanceWidth(glyph: number): number {
      try {
        font.outline(glyph);
      } catch (error) {
        if (!(error instanceof FontError)) throw error;
        const advance = metrics(glyph);
        if (advance !== undefined) return advance;
      }
      return font.advanceWidth(glyph);
    },
  };
}

function parseSfntProgram(bytes: Uint8Array): FontProgram {
  const tables = readSfntTables(bytes);
  const cff = tables.get('CFF ');
  if (cff === undefined || (tables.has('glyf') && tables.has('loca'))) {
    return { kind: 'truetype', font: parseTrueTypeTables(tables) };
  }
  const parsed = parseCff(cff);
  const metrics = parseHorizontalMetrics(tables.get('hhea'), tables.get('hmtx'), parsed.glyphCount);
  const font = metrics === undefined ? parsed : withFallbackAdvances(parsed, metrics);
  const cmap = tables.get('cmap');
  const cmaps = cmap === undefined ? [] : parseCmap(cmap, font.glyphCount);
  return { kind: 'outline', font, cmaps, advances: emAdvances(tables.get('head'), metrics) };
}

function emAdvances(
  head: Uint8Array | undefined,
  metrics: AdvanceWidths | undefined,
): AdvanceWidths | undefined {
  if (head === undefined || metrics === undefined) return undefined;
  if (head.length < HEAD_UNITS_PER_EM_OFFSET + 2) return undefined;
  const unitsPerEm = new ByteReader(head).u16At(HEAD_UNITS_PER_EM_OFFSET);
  if (unitsPerEm === 0) return undefined;
  return (glyph) => {
    const advance = metrics(glyph);
    return advance === undefined ? undefined : advance / unitsPerEm;
  };
}

export function parseFontProgram(bytes: Uint8Array): FontProgram {
  if (hasSfntSignature(bytes)) return parseSfntProgram(bytes);
  if (hasCffSignature(bytes)) return { kind: 'outline', font: parseCff(bytes), cmaps: [] };
  if (hasType1Signature(bytes)) return { kind: 'outline', font: parseType1(bytes), cmaps: [] };
  throw new FontError('El formato del programa de fuente no se reconoce');
}
