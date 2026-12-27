import { ByteReader } from './byte-reader.ts';
import { FontError } from './font-error.ts';

export type GlyphSubstitution = (glyph: number) => number;

const FEATURE_LIST_POSITION = 6;
const LOOKUP_LIST_POSITION = 8;
const FEATURE_RECORD_SIZE = 6;
const TAG_SIZE = 4;
const VERTICAL_TAG = 'vert';
const SINGLE_SUBSTITUTION = 1;
const DELTA_FORMAT = 1;
const LIST_FORMAT = 2;
const COVERAGE_LIST_FORMAT = 1;
const COVERAGE_RANGE_FORMAT = 2;
const RANGE_RECORD_SIZE = 6;
const SUBTABLES_POSITION = 6;
const SUBSTITUTES_POSITION = 6;
const GLYPH_MODULUS = 0x10000;
const MAX_SUBTABLES = 256;
const MAX_COVERED_GLYPHS = 0x10000;

type Budget = {
  subtables: number;
  glyphs: number;
};

function spend(budget: Budget, kind: keyof Budget, amount: number): void {
  budget[kind] -= amount;
  if (budget[kind] < 0) throw new FontError('La tabla GSUB supera el tope de sustituciones');
}

function readTag(reader: ByteReader, offset: number): string {
  let tag = '';
  for (let index = 0; index < TAG_SIZE; index++) {
    tag += String.fromCharCode(reader.u8At(offset + index));
  }
  return tag;
}

function verticalLookups(reader: ByteReader): number[] {
  const list = reader.u16At(FEATURE_LIST_POSITION);
  const count = reader.u16At(list);
  const lookups = new Set<number>();
  const features = new Set<number>();
  for (let index = 0; index < count; index++) {
    const record = list + 2 + index * FEATURE_RECORD_SIZE;
    if (readTag(reader, record) !== VERTICAL_TAG) continue;
    const feature = list + reader.u16At(record + TAG_SIZE);
    if (features.has(feature)) continue;
    features.add(feature);
    const lookupCount = reader.u16At(feature + 2);
    for (let item = 0; item < lookupCount; item++)
      lookups.add(reader.u16At(feature + 4 + item * 2));
  }
  return [...lookups].sort((a, b) => a - b);
}

function readCoverage(reader: ByteReader, offset: number, budget: Budget): number[] {
  const format = reader.u16At(offset);
  const count = reader.u16At(offset + 2);
  const glyphs: number[] = [];
  if (format === COVERAGE_LIST_FORMAT) {
    spend(budget, 'glyphs', count);
    for (let index = 0; index < count; index++) glyphs.push(reader.u16At(offset + 4 + index * 2));
    return glyphs;
  }
  if (format !== COVERAGE_RANGE_FORMAT) return glyphs;
  for (let index = 0; index < count; index++) {
    const record = offset + 4 + index * RANGE_RECORD_SIZE;
    const first = reader.u16At(record);
    const last = reader.u16At(record + 2);
    spend(budget, 'glyphs', Math.max(0, last - first + 1));
    for (let glyph = first; glyph <= last; glyph++) glyphs.push(glyph);
  }
  return glyphs;
}

function readSubtable(
  reader: ByteReader,
  offset: number,
  budget: Budget,
  out: Map<number, number>,
): void {
  const format = reader.u16At(offset);
  if (format !== DELTA_FORMAT && format !== LIST_FORMAT) return;
  const covered = readCoverage(reader, offset + reader.u16At(offset + 2), budget);
  const value = reader.u16At(offset + 4);
  for (const [index, glyph] of covered.entries()) {
    if (out.has(glyph)) continue;
    if (format === DELTA_FORMAT) out.set(glyph, (glyph + value) % GLYPH_MODULUS);
    else if (index < value) out.set(glyph, reader.u16At(offset + SUBSTITUTES_POSITION + index * 2));
  }
}

export function parseVerticalSubstitutions(table: Uint8Array): GlyphSubstitution {
  const reader = new ByteReader(table);
  const list = reader.u16At(LOOKUP_LIST_POSITION);
  const lookupCount = reader.u16At(list);
  const budget: Budget = { subtables: MAX_SUBTABLES, glyphs: MAX_COVERED_GLYPHS };
  const lookups: Map<number, number>[] = [];
  for (const index of verticalLookups(reader)) {
    if (index >= lookupCount) continue;
    const lookup = list + reader.u16At(list + 2 + index * 2);
    if (reader.u16At(lookup) !== SINGLE_SUBSTITUTION) continue;
    const count = reader.u16At(lookup + 4);
    spend(budget, 'subtables', count);
    const substitutions = new Map<number, number>();
    for (let item = 0; item < count; item++) {
      const subtable = lookup + reader.u16At(lookup + SUBTABLES_POSITION + item * 2);
      readSubtable(reader, subtable, budget, substitutions);
    }
    lookups.push(substitutions);
  }
  return (glyph) => lookups.reduce((current, map) => map.get(current) ?? current, glyph);
}
