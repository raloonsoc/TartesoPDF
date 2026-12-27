import { describe, expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { decodeJpeg } from '../src/images/jpeg.ts';
import { buildCorpus, POSTSCRIPT_PROGRAM } from './cold/corpus.ts';
import { encodeGrayJpeg } from './cold/jpeg-encoder.ts';

const CHANNELS = 4;
const WHITE_SAMPLE = 255;
const TEST_SIDE = 200;

describe('conjunto de documentos en frío', () => {
  const corpus = buildCorpus();

  test('el documento postscript va aparte y evalúa un programa con condicionales', () => {
    expect(corpus.filter((entry) => entry.set !== 'normal').map((entry) => entry.name)).toEqual([
      'postscript',
    ]);
    const operators = POSTSCRIPT_PROGRAM.split(/[\s{}]+/).filter((token) => /^[a-z]/.test(token));
    expect(operators.length).toBeGreaterThan(200);
    for (const operator of ['ifelse', 'cvi', 'mod']) expect(operators).toContain(operator);
    expect(POSTSCRIPT_PROGRAM).toMatch(/\d\.\d/);
  });

  test('cubre los siete casos y se construye igual cada vez', () => {
    expect(corpus.map((entry) => entry.name)).toEqual([
      'texto',
      'vectorial',
      'escaneo',
      'transparencia',
      'degradado',
      'pesada',
      'postscript',
    ]);
    expect(buildCorpus().map((entry) => Bun.hash(entry.bytes))).toEqual(
      corpus.map((entry) => Bun.hash(entry.bytes)),
    );
  });

  for (const entry of corpus) {
    test(`${entry.name} se dibuja entero, sin problemas y con tinta`, () => {
      const rendered = openDocument(entry.bytes).renderPage(0, TEST_SIDE);

      expect(rendered.problems).toEqual([]);
      expect(rendered.completion.kind).toBe('complete');
      const { pixels } = rendered.surface;
      let inked = 0;
      for (let offset = 0; offset < pixels.length; offset += CHANNELS) {
        if (pixels[offset] !== WHITE_SAMPLE) inked += 1;
      }
      expect(inked).toBeGreaterThan(TEST_SIDE);
    });
  }

  test('el JPEG generado se decodifica como la imagen de partida', () => {
    const width = 24;
    const height = 16;
    const samples = Uint8Array.from({ length: width * height }, (_, index) => {
      const x = index % width;
      return x < width / 2 ? 40 + x * 4 : 200;
    });

    const image = decodeJpeg(encodeGrayJpeg(samples, width, height));

    expect([image.width, image.height, image.components]).toEqual([width, height, 1]);
    const decoded: number[] = [];
    const rows = image.rows();
    for (let row = rows.next(); row.done !== true; row = rows.next()) decoded.push(...row.value);
    expect(decoded.length).toBe(samples.length);
    const worstError = Math.max(
      ...decoded.map((value, index) => Math.abs(value - (samples[index] ?? 0))),
    );
    expect(worstError).toBeLessThanOrEqual(2);
  });
});
