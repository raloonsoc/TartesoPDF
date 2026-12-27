import { deflateSync } from 'node:zlib';

export const MILLION_PAGES = 1_000_000;

const OBJECTS_PER_STREAM = 5000;
const XREF_ROW_BYTES = 7;
const LIE_INTERVAL = 1000;
const FASTEST_LEVEL = 1;

const encoder = new TextEncoder();

export function buildMillionPagePdf(): Uint8Array {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const append = (chunk: string | Uint8Array): void => {
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    chunks.push(bytes);
    length += bytes.length;
  };

  const firstNode = 2;
  const firstLeaf = firstNode + MILLION_PAGES;
  const compressedCount = 2 * MILLION_PAGES;
  const firstStream = firstNode + compressedCount;
  const streamCount = Math.ceil(compressedCount / OBJECTS_PER_STREAM);
  const xrefNumber = firstStream + streamCount;
  const rows = new Uint8Array((xrefNumber + 1) * XREF_ROW_BYTES);
  const view = new DataView(rows.buffer);
  const row = (number: number, kind: number, first: number, second: number): void => {
    const offset = number * XREF_ROW_BYTES;
    view.setUint8(offset, kind);
    view.setUint32(offset + 1, first);
    view.setUint16(offset + 5, second);
  };

  const object = (index: number): string => {
    if (index >= MILLION_PAGES) {
      const last = index === compressedCount - 1;
      return last ? '<</Type/Page/MediaBox[0 0 200 100]>>' : '<</Type/Page>>';
    }
    const next = index + 1 < MILLION_PAGES ? ` ${firstNode + index + 1} 0 R` : '';
    const lie = index % LIE_INTERVAL === 0 ? (index % (2 * LIE_INTERVAL) === 0 ? 1 : 1e9) : 0;
    const count = lie === 0 ? MILLION_PAGES - index : lie;
    const box = index === 0 ? '/MediaBox[0 0 100 100]' : '';
    return `<</Type/Pages${box}/Count ${count}/Kids[${firstLeaf + index} 0 R${next}]>>`;
  };

  append('%PDF-1.7\n');
  row(1, 1, length, 0);
  append(`1 0 obj\n<</Type/Catalog/Pages ${firstNode} 0 R>>\nendobj\n`);

  for (let stream = 0; stream < streamCount; stream += 1) {
    const number = firstStream + stream;
    const start = stream * OBJECTS_PER_STREAM;
    const end = Math.min(start + OBJECTS_PER_STREAM, compressedCount);
    let header = '';
    let body = '';
    for (let index = start; index < end; index += 1) {
      header += `${firstNode + index} ${body.length} `;
      body += `${object(index)}\n`;
      row(firstNode + index, 2, number, index - start);
    }
    const data = deflateSync(header + body, { level: FASTEST_LEVEL });
    row(number, 1, length, 0);
    append(
      `${number} 0 obj\n<</Type/ObjStm/N ${end - start}/First ${header.length}/Filter/FlateDecode/Length ${data.length}>>\nstream\n`,
    );
    append(data);
    append('\nendstream\nendobj\n');
  }

  const xref = length;
  row(xrefNumber, 1, xref, 0);
  const data = deflateSync(rows, { level: FASTEST_LEVEL });
  append(
    `${xrefNumber} 0 obj\n<</Type/XRef/Size ${xrefNumber + 1}/W[1 4 2]/Root 1 0 R/Filter/FlateDecode/Length ${data.length}>>\nstream\n`,
  );
  append(data);
  append(`\nendstream\nendobj\nstartxref\n${xref}\n%%EOF\n`);

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
