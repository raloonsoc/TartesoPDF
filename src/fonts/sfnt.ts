import { ByteReader } from './byte-reader.ts';
import { FontError } from './font-error.ts';

export type SfntTables = ReadonlyMap<string, Uint8Array>;

const SFNT_TRUETYPE = 0x00010000;
const SFNT_TRUE = 0x74727565;
const SFNT_OTTO = 0x4f54544f;
const SFNT_TTCF = 0x74746366;
const DIRECTORY_HEADER_SIZE = 12;
const TABLE_RECORD_SIZE = 16;
const TTC_HEADER_SIZE = 12;
const TTC_FIRST_OFFSET_POSITION = 12;
const MAX_TABLES = 1024;
const TAG_BYTES = 4;

type SfntDirectory = {
  readonly reader: ByteReader;
  readonly version: number;
  readonly directoryOffset: number;
};

function readTag(reader: ByteReader): string {
  const first = reader.u8();
  const second = reader.u8();
  const third = reader.u8();
  const fourth = reader.u8();
  return String.fromCharCode(first, second, third, fourth);
}

function openSfntDirectory(bytes: Uint8Array): SfntDirectory {
  const reader = new ByteReader(bytes);
  let version = reader.u32At(0);
  let directoryOffset = 0;
  if (version === SFNT_TTCF) {
    reader.checkRange(0, TTC_HEADER_SIZE);
    const numFonts = reader.u32At(8);
    if (numFonts === 0) throw new FontError('La colección TTC no contiene ninguna fuente');
    directoryOffset = reader.u32At(TTC_FIRST_OFFSET_POSITION);
    reader.checkRange(directoryOffset, DIRECTORY_HEADER_SIZE);
    version = reader.u32At(directoryOffset);
  }
  return { reader, version, directoryOffset };
}

function readTableCount(reader: ByteReader, directoryOffset: number): number {
  reader.seek(directoryOffset + TAG_BYTES);
  const numTables = reader.u16();
  reader.skip(6);
  if (numTables > MAX_TABLES) {
    throw new FontError(
      `La fuente declara ${numTables} tablas, por encima del tope de ${MAX_TABLES}`,
    );
  }
  return Math.min(numTables, Math.floor((reader.length - reader.offset) / TABLE_RECORD_SIZE));
}

export function hasSfntSignature(bytes: Uint8Array): boolean {
  if (bytes.length < TAG_BYTES) return false;
  const version = new ByteReader(bytes).u32At(0);
  return (
    version === SFNT_TRUETYPE ||
    version === SFNT_TRUE ||
    version === SFNT_OTTO ||
    version === SFNT_TTCF
  );
}

export function readSfntTables(bytes: Uint8Array): SfntTables {
  const { reader, version, directoryOffset } = openSfntDirectory(bytes);
  if (version !== SFNT_TRUETYPE && version !== SFNT_TRUE && version !== SFNT_OTTO) {
    throw new FontError(
      `Versión de fuente no admitida: 0x${version.toString(16).padStart(8, '0')}`,
    );
  }
  const numTables = readTableCount(reader, directoryOffset);
  const tables = new Map<string, Uint8Array>();
  for (let index = 0; index < numTables; index++) {
    const tag = readTag(reader);
    reader.skip(4);
    const offset = reader.u32();
    const length = reader.u32();
    if (tables.has(tag) || offset >= bytes.length) continue;
    tables.set(tag, bytes.subarray(offset, Math.min(offset + length, bytes.length)));
  }
  return tables;
}
