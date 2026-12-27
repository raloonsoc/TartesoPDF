import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import cns1Path from './cid-unicode/Adobe-CNS1.bin' with { type: 'file' };
import gb1Path from './cid-unicode/Adobe-GB1.bin' with { type: 'file' };
import japan1Path from './cid-unicode/Adobe-Japan1.bin' with { type: 'file' };
import korea1Path from './cid-unicode/Adobe-Korea1.bin' with { type: 'file' };
import { FontError } from './font-error.ts';

export type CidCollection = 'Japan1' | 'GB1' | 'CNS1' | 'Korea1';

export type CidUnicode = (cid: number) => string | undefined;

const PATHS: Readonly<Record<CidCollection, string>> = {
  Japan1: japan1Path,
  GB1: gb1Path,
  CNS1: cns1Path,
  Korea1: korea1Path,
};

const REGISTRY = 'Adobe';
const CID_LIMIT = 0x10000;
const COUNT_BYTES = 4;
const UNIT_BYTES = 2;
const MAX_TABLE_BYTES = 1024 * 1024;

const loaded = new Map<CidCollection, CidUnicode>();

export function cidCollectionFor(
  registry: string | undefined,
  ordering: string | undefined,
): CidCollection | undefined {
  if (registry !== REGISTRY) return undefined;
  switch (ordering) {
    case 'Japan1':
    case 'GB1':
    case 'CNS1':
    case 'Korea1':
      return ordering;
    default:
      return undefined;
  }
}

function readTable(collection: CidCollection): Buffer {
  try {
    return inflateRawSync(readFileSync(PATHS[collection]), { maxOutputLength: MAX_TABLE_BYTES });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new FontError(`No se pudo leer la tabla Unicode de Adobe-${collection}: ${detail}`);
  }
}

export function loadCidUnicode(collection: CidCollection): CidUnicode {
  const cached = loaded.get(collection);
  if (cached !== undefined) return cached;
  const data = readTable(collection);
  const count = data.length < COUNT_BYTES ? CID_LIMIT + 1 : data.readUInt32BE(0);
  if (count > CID_LIMIT || COUNT_BYTES + count > data.length) {
    throw new FontError(`La tabla Unicode de Adobe-${collection} está truncada`);
  }
  const offsets = new Uint32Array(count + 1);
  let offset = COUNT_BYTES + count;
  for (let cid = 0; cid < count; cid++) {
    offsets[cid] = offset;
    offset += (data[COUNT_BYTES + cid] ?? 0) * UNIT_BYTES;
  }
  offsets[count] = offset;
  if (offset > data.length) {
    throw new FontError(`La tabla Unicode de Adobe-${collection} está truncada`);
  }
  const lookup: CidUnicode = (cid) => {
    if (!Number.isInteger(cid) || cid < 0 || cid >= count) return undefined;
    const end = offsets[cid + 1] ?? 0;
    let text = '';
    for (let at = offsets[cid] ?? end; at < end; at += UNIT_BYTES) {
      text += String.fromCharCode(data.readUInt16BE(at));
    }
    return text.length === 0 ? undefined : text;
  };
  loaded.set(collection, lookup);
  return lookup;
}
