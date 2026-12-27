import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { parseToUnicodeMap } from '../src/fonts/to-unicode-map.ts';

const COLLECTIONS = ['Japan1', 'GB1', 'CNS1', 'Korea1'];
const CID_LIMIT = 0x10000;
const CID_BYTES = 2;
const COUNT_BYTES = 4;
const UNIT_BYTES = 2;
const MAX_UNITS = 255;

const [sourceDirectory, outputDirectory] = process.argv.slice(2);
if (sourceDirectory === undefined || outputDirectory === undefined) {
  throw new Error('Uso: bun scripts/generate-cid-unicode.ts <pdf2unicode> <salida>');
}

for (const collection of COLLECTIONS) {
  const source = readFileSync(join(sourceDirectory, `Adobe-${collection}-UCS2`));
  const { map, error } = parseToUnicodeMap(source);
  if (error !== undefined) throw new Error(`Adobe-${collection}-UCS2: ${error}`);
  const texts: string[] = [];
  let count = 0;
  for (let cid = 0; cid < CID_LIMIT; cid++) {
    const text = map.lookup(cid, CID_BYTES) ?? '';
    if (text.length > MAX_UNITS) throw new Error(`El CID ${cid} tiene un texto demasiado largo`);
    texts.push(text);
    if (text.length > 0) count = cid + 1;
  }
  const used = texts.slice(0, count);
  const units = used.join('');
  const data = Buffer.alloc(COUNT_BYTES + count + units.length * UNIT_BYTES);
  data.writeUInt32BE(count, 0);
  for (let cid = 0; cid < count; cid++) data[COUNT_BYTES + cid] = used[cid]?.length ?? 0;
  for (let index = 0; index < units.length; index++) {
    data.writeUInt16BE(units.charCodeAt(index), COUNT_BYTES + count + index * UNIT_BYTES);
  }
  const compressed = deflateRawSync(data, { level: 9 });
  writeFileSync(join(outputDirectory, `Adobe-${collection}.bin`), compressed);
  process.stdout.write(`Adobe-${collection}: ${count} CIDs, ${compressed.length} bytes\n`);
}
