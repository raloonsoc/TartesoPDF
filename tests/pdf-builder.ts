import { deflateSync } from 'node:zlib';

export type PdfFixture = string | { dictionary: string; data: Uint8Array };

const encoder = new TextEncoder();

function highestNumber(numbers: Iterable<number>): number {
  let highest = 0;
  for (const number of numbers) {
    if (number > highest) highest = number;
  }
  return highest;
}

export function buildClassicPdf(
  objects: ReadonlyMap<number, PdfFixture>,
  trailerEntries = '',
): Uint8Array {
  const pdf = new PdfBuilder();
  for (const [number, object] of objects) pdf.object(number, object);
  return pdf.finishClassic(trailerEntries);
}

export function buildCompressedPdf(
  objects: ReadonlyMap<number, PdfFixture>,
  trailerEntries = '',
  objectStreamEntries = '',
  compress: (data: Uint8Array) => Uint8Array = deflateSync,
  uncompressed: ReadonlySet<number> = new Set(),
): Uint8Array {
  const pdf = new PdfBuilder();
  const streamNumber = highestNumber(objects.keys()) + 1;
  const compressed = new Map<number, number>();
  let header = '';
  let body = '';
  let bodyLength = 0;
  for (const [number, object] of objects) {
    if (typeof object !== 'string' || uncompressed.has(number)) {
      pdf.object(number, object);
      continue;
    }
    compressed.set(number, compressed.size);
    header += `${number} ${bodyLength} `;
    const item = `${object}\n`;
    body += item;
    bodyLength += encoder.encode(item).length;
  }
  pdf.object(streamNumber, {
    dictionary: `/Type /ObjStm /N ${compressed.size} /First ${encoder.encode(header).length} /Filter /FlateDecode ${objectStreamEntries}`,
    data: compress(encoder.encode(header + body)),
  });
  return pdf.finishCompressed(streamNumber, compressed, trailerEntries);
}

class PdfBuilder {
  private readonly chunks: Uint8Array[] = [];
  private readonly offsets = new Map<number, number>();
  private length = 0;

  constructor() {
    this.append('%PDF-1.7\n');
  }

  private append(chunk: string | Uint8Array): void {
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  object(number: number, object: PdfFixture): void {
    this.offsets.set(number, this.length);
    this.append(`${number} 0 obj\n`);
    if (typeof object === 'string') {
      this.append(object);
    } else {
      this.append(`<< /Length ${object.data.length} ${object.dictionary} >>\nstream\n`);
      this.append(object.data);
      this.append('\nendstream');
    }
    this.append('\nendobj\n');
  }

  finishClassic(trailerEntries: string): Uint8Array {
    const xref = this.length;
    this.append('xref\n0 1\n0000000000 65535 f \n');
    for (const [number, offset] of this.offsets) {
      this.append(`${number} 1\n${String(offset).padStart(10, '0')} 00000 n \n`);
    }
    const size = highestNumber(this.offsets.keys()) + 1;
    this.append(`trailer\n<< /Size ${size} ${trailerEntries} >>\n`);
    return this.finish(xref);
  }

  finishCompressed(
    streamNumber: number,
    compressed: ReadonlyMap<number, number>,
    trailerEntries: string,
  ): Uint8Array {
    const xref = this.length;
    const xrefNumber = streamNumber + 1;
    this.offsets.set(xrefNumber, xref);
    const numbers = [0, ...this.offsets.keys(), ...compressed.keys()].sort((a, b) => a - b);
    const widths = [1, 4, 2];
    const rowBytes = widths.reduce((total, width) => total + width, 0);
    const rows = new Uint8Array(numbers.length * (rowBytes + 1));
    let previous = new Uint8Array(rowBytes);
    let offset = 0;
    for (const number of numbers) {
      const row = new Uint8Array(rowBytes);
      const view = new DataView(row.buffer);
      const index = compressed.get(number);
      if (index !== undefined) {
        row[0] = 2;
        view.setUint32(1, streamNumber);
        view.setUint16(5, index);
      } else if (number === 0) {
        view.setUint16(5, 65_535);
      } else {
        row[0] = 1;
        view.setUint32(1, this.offsets.get(number) ?? 0);
      }
      rows[offset++] = 2;
      for (let column = 0; column < rowBytes; column += 1) {
        rows[offset++] = (row[column] ?? 0) - (previous[column] ?? 0);
      }
      previous = row;
    }
    const index = numbers.map((number) => `${number} 1`).join(' ');
    this.object(xrefNumber, {
      dictionary: `/Type /XRef /Size ${xrefNumber + 1} /W [${widths.join(' ')}] /Index [${index}] /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns ${rowBytes} >> ${trailerEntries}`,
      data: deflateSync(rows),
    });
    return this.finish(xref);
  }

  private finish(xref: number): Uint8Array {
    this.append(`startxref\n${xref}\n%%EOF\n`);
    const bytes = new Uint8Array(this.length);
    let offset = 0;
    for (const chunk of this.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }
}
