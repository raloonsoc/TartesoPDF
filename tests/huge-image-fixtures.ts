import { deflateSync } from 'node:zlib';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();

export type ImagePdf = {
  readonly dictionary: string;
  readonly data: Uint8Array;
  readonly content?: string;
  readonly extra?: readonly (readonly [number, PdfFixture])[];
};

export function imagePdf(image: ImagePdf): Uint8Array {
  const content = image.content ?? '100 0 0 100 0 0 cm /Im Do';
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [
        3,
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>',
      ],
      [4, { dictionary: `/Type /XObject /Subtype /Image ${image.dictionary}`, data: image.data }],
      [5, { dictionary: '', data: encoder.encode(content) }],
      ...(image.extra ?? []),
    ]),
    '/Root 1 0 R',
  );
}

export function bandedRows(
  rowBytes: number,
  height: number,
  values: readonly number[],
): Uint8Array {
  const data = new Uint8Array(rowBytes * height);
  values.forEach((value, band) => {
    const first = Math.floor((band * height) / values.length);
    const end = Math.floor(((band + 1) * height) / values.length);
    data.fill(value, first * rowBytes, end * rowBytes);
  });
  return data;
}

export function compressed(data: Uint8Array): Uint8Array {
  return deflateSync(data, { level: 1 });
}

export function pngFiltered(data: Uint8Array, rowBytes: number, pixelBytes: number): Uint8Array {
  const rows = data.length / rowBytes;
  const output = new Uint8Array(rows * (rowBytes + 1));
  const at = (x: number, y: number) => (x < 0 || y < 0 ? 0 : (data[y * rowBytes + x] ?? 0));
  for (let y = 0; y < rows; y++) {
    const tag = y % 5;
    output[y * (rowBytes + 1)] = tag;
    for (let x = 0; x < rowBytes; x++) {
      const left = at(x - pixelBytes, y);
      const up = at(x, y - 1);
      const corner = at(x - pixelBytes, y - 1);
      const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][tag] ?? 0;
      output[y * (rowBytes + 1) + 1 + x] = at(x, y) - predicted;
    }
  }
  return output;
}

export function tiffFiltered(data: Uint8Array, rowBytes: number, pixelBytes: number): Uint8Array {
  return data.map((value, index) =>
    index % rowBytes < pixelBytes ? value : value - (data[index - pixelBytes] ?? 0),
  );
}

function paeth(left: number, up: number, corner: number): number {
  const estimate = left + up - corner;
  const a = Math.abs(estimate - left);
  const b = Math.abs(estimate - up);
  const c = Math.abs(estimate - corner);
  if (a <= b && a <= c) return left;
  return b <= c ? up : corner;
}
