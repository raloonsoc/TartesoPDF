import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import cmapArchivePath from './cmap-resources.bin' with { type: 'file' };
import { type CharacterMap, buildCharacterMap } from './character-map.ts';
import { MAX_CMAP_BYTES, parseCharacterMapSource } from './character-map-parser.ts';
import { FontError } from './font-error.ts';

export const MAX_USECMAP_DEPTH = 8;

const ARCHIVE_MAGIC = 'TCMAP001';
const ARCHIVE_HEADER_SIZE = 12;
const NAME_LENGTH_SIZE = 2;
const ENTRY_FIELDS_SIZE = 12;

type ArchiveEntry = {
  readonly offset: number;
  readonly compressedLength: number;
  readonly originalLength: number;
};

type ArchiveIndex = {
  readonly entries: ReadonlyMap<string, ArchiveEntry>;
  readonly names: readonly string[];
};

let archiveBytes: Uint8Array | undefined;
let archiveIndex: ArchiveIndex | undefined;
const loaded = new Map<string, CharacterMap>();

function readU16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) * 256 + (bytes[offset + 1] ?? 0);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) * 0x1000000 +
    (bytes[offset + 1] ?? 0) * 0x10000 +
    (bytes[offset + 2] ?? 0) * 0x100 +
    (bytes[offset + 3] ?? 0)
  );
}

function decodeAscii(bytes: Uint8Array, offset: number, length: number): string {
  let text = '';
  for (let index = 0; index < length; index++) {
    text += String.fromCharCode(bytes[offset + index] ?? 0);
  }
  return text;
}

function readArchiveBytes(): Uint8Array {
  if (archiveBytes !== undefined) return archiveBytes;
  let data: Uint8Array;
  try {
    data = new Uint8Array(readFileSync(cmapArchivePath));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new FontError(`No se pudo leer el recurso de CMaps: ${detail}`);
  }
  if (
    data.length < ARCHIVE_HEADER_SIZE ||
    decodeAscii(data, 0, ARCHIVE_MAGIC.length) !== ARCHIVE_MAGIC
  ) {
    throw new FontError('El recurso de CMaps tiene una cabecera inválida');
  }
  archiveBytes = data;
  return data;
}

function loadArchiveIndex(): ArchiveIndex {
  if (archiveIndex !== undefined) return archiveIndex;
  const bytes = readArchiveBytes();
  const count = readU32(bytes, 8);
  if (count > 100_000) {
    throw new FontError(`El recurso de CMaps declara demasiadas entradas: ${count}`);
  }
  const entries = new Map<string, ArchiveEntry>();
  const names: string[] = [];
  let cursor = ARCHIVE_HEADER_SIZE;
  for (let index = 0; index < count; index++) {
    if (cursor + NAME_LENGTH_SIZE > bytes.length) {
      throw new FontError('El índice del recurso de CMaps está truncado');
    }
    const nameLength = readU16(bytes, cursor);
    cursor += NAME_LENGTH_SIZE;
    if (nameLength === 0 || cursor + nameLength + ENTRY_FIELDS_SIZE > bytes.length) {
      throw new FontError('El índice del recurso de CMaps está truncado');
    }
    const name = decodeAscii(bytes, cursor, nameLength);
    cursor += nameLength;
    const offset = readU32(bytes, cursor);
    const compressedLength = readU32(bytes, cursor + 4);
    const originalLength = readU32(bytes, cursor + 8);
    cursor += ENTRY_FIELDS_SIZE;
    if (
      offset < ARCHIVE_HEADER_SIZE ||
      offset + compressedLength > bytes.length ||
      originalLength > MAX_CMAP_BYTES
    ) {
      throw new FontError(`La entrada /${name} del recurso de CMaps está fuera de límites`);
    }
    entries.set(name, { offset, compressedLength, originalLength });
    names.push(name);
  }
  archiveIndex = { entries, names };
  return archiveIndex;
}

export function listPredefinedCmapNames(): readonly string[] {
  return [...loadArchiveIndex().names];
}

function decompressEntry(name: string, entry: ArchiveEntry): Uint8Array {
  const bytes = readArchiveBytes();
  const compressed = bytes.subarray(entry.offset, entry.offset + entry.compressedLength);
  let inflated: Uint8Array;
  try {
    inflated = new Uint8Array(inflateRawSync(compressed));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new FontError(`No se pudo descomprimir el CMap predefinido /${name}: ${detail}`);
  }
  if (inflated.length !== entry.originalLength) {
    throw new FontError(`El CMap predefinido /${name} no tiene la longitud declarada`);
  }
  return inflated;
}

export function loadPredefinedCmap(name: string, chain: readonly string[] = []): CharacterMap {
  const cached = loaded.get(name);
  if (cached !== undefined) return cached;
  if (chain.includes(name)) {
    throw new FontError(`Ciclo en usecmap al cargar el CMap /${name}`);
  }
  if (chain.length >= MAX_USECMAP_DEPTH) {
    throw new FontError(
      `La cadena usecmap del CMap /${name} supera el tope de ${MAX_USECMAP_DEPTH}`,
    );
  }
  const entry = loadArchiveIndex().entries.get(name);
  if (entry === undefined) {
    throw new FontError(`CMap predefinido desconocido: /${name}`);
  }
  const bytes = decompressEntry(name, entry);
  const definition = parseCharacterMapSource(bytes);
  if (definition.error !== undefined) {
    throw new FontError(`El CMap predefinido /${name} no es válido: ${definition.error}`);
  }
  let base: CharacterMap | undefined;
  if (definition.useCmapName !== undefined) {
    base = loadPredefinedCmap(definition.useCmapName, [...chain, name]);
  }
  const map = buildCharacterMap(definition, base);
  loaded.set(name, map);
  return map;
}
