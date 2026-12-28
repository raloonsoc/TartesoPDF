import { expect, test } from 'bun:test';
import { availableParallelism } from 'node:os';
import { deflateSync } from 'node:zlib';

import { openDocument, type OpenOptions } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const TEAM = 3;
const SIDE = 200;
const WHOLE_CONTENT_BYTES = 64 * 1024 * 1024;
const THIN_VERBS = 100_100;
const HUGE_VERBS = (1 << 21) + 16;
const DENSE_SHAPES = 101_000;

const ALONE: OpenOptions = { parallel: false };
const SHARED: OpenOptions = {
  parallel: {
    startAfterMilliseconds: 0,
    maxWorkers: TEAM,
    maxResidentBytes: Number.POSITIVE_INFINITY,
    startTimeoutMilliseconds: 20_000,
  },
};

function chunkedContent(): Uint8Array {
  const shapes: string[] = ['/Half gs '];
  for (let index = 0; index < DENSE_SHAPES; index++) {
    const x = (index * 37) % 1990;
    const y = (index * 91) % 1990;
    shapes.push(`${x / 10} ${y / 10} 0.7 0.7 re f `);
    if (index % 101 === 0) shapes.push(`${x / 10} ${y / 10} m ${x / 10 + 0.5} ${y / 10} l S `);
    if (index % 103 === 0) {
      shapes.push(`${x / 10} ${y / 10} m ${x / 10 + 0.6} ${y / 10} 0 0 ${x / 10} ${y / 10} c f `);
    }
  }
  shapes.push('.01 w 0 0 m ', '200 200 l 0 0 l '.repeat(THIN_VERBS / 2), 'S ');
  shapes.push('6 w [9 4] 0 d 0 100 m ', '90 100 l '.repeat(HUGE_VERBS), '200 30 l S ');
  const drawing = new TextEncoder().encode(shapes.join(''));
  const content = new Uint8Array(WHOLE_CONTENT_BYTES + drawing.length).fill(0x20);
  content.set(drawing, WHOLE_CONTENT_BYTES);
  return content;
}

test.skipIf(availableParallelism() <= TEAM)(
  'una página leída por partes sale igual con uno y con varios núcleos',
  () => {
    const stream: PdfFixture = {
      dictionary: '/Filter /FlateDecode',
      data: deflateSync(chunkedContent(), { level: 1 }),
    };
    const bytes = buildClassicPdf(
      new Map<number, PdfFixture>([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [
          3,
          '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /ExtGState << /Half 5 0 R >> >> /Contents 4 0 R >>',
        ],
        [4, stream],
        [5, '<< /ca 0.4 /CA 0.6 >>'],
      ]),
      '/Root 1 0 R',
    );

    const alone = openDocument(bytes, ALONE).renderPage(0, SIDE);
    const shared = openDocument(bytes, SHARED).renderPage(0, SIDE);

    expect(shared.workers).toBe(TEAM);
    expect(shared.completion).toEqual(alone.completion);
    expect(alone.completion).toEqual({ kind: 'complete' });
    expect(shared.problems).toEqual(alone.problems);
    expect(alone.problems).toEqual([]);
    expect(Buffer.from(shared.surface.pixels).equals(Buffer.from(alone.surface.pixels))).toBe(true);
  },
  60_000,
);
