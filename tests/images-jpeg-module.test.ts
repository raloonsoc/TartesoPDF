import { expect, test } from 'bun:test';
import { ImageError } from '../src/images/image-error.ts';
import { decodeJpeg } from '../src/images/jpeg.ts';
import { chooseChromaLayout, convertYcc } from '../src/images/jpeg-color.ts';
import { openJpegModule } from '../src/images/jpeg-module.ts';
import { parseJpegHeader } from '../src/images/jpeg-parse.ts';
import { encodeGrayJpeg } from './cold/jpeg-encoder.ts';
import { bytesFromBase64, CMYK_BASELINE, RESTART_RGB } from './jpeg-fixtures.ts';

const WIDTH = 40;
const HEIGHT = 64;
const MAX_CODEC_ERROR = 2;

function gradient(): Uint8Array {
  return Uint8Array.from(
    { length: WIDTH * HEIGHT },
    (_, index) => (index % WIDTH) * 4 + Math.floor(index / WIDTH),
  );
}

function rowsUntilFailure(data: Uint8Array): { rows: Uint8Array[]; failure: unknown } {
  const rows: Uint8Array[] = [];
  const iterator = decodeJpeg(data).rows();
  try {
    for (let next = iterator.next(); !next.done; next = iterator.next()) rows.push(next.value);
  } catch (error) {
    return { rows, failure: error };
  }
  return { rows, failure: undefined };
}

function requireModule(data: Uint8Array) {
  const module = openJpegModule(data, parseJpegHeader(data));
  if (module === undefined) throw new Error('El módulo no acepta el JPEG de prueba');
  return module;
}

test('un degradado gris vuelve a sus valores salvo el error del códec', () => {
  const samples = gradient();

  const { rows, failure } = rowsUntilFailure(encodeGrayJpeg(samples, WIDTH, HEIGHT));

  expect(failure).toBeUndefined();
  expect(rows).toHaveLength(HEIGHT);
  const worst = Math.max(
    ...rows.flatMap((row, y) =>
      [...row].map((value, x) => Math.abs(value - (samples[y * WIDTH + x] ?? 0))),
    ),
  );
  expect(worst).toBeLessThanOrEqual(MAX_CODEC_ERROR);
});

test('un JPEG cortado entrega las filas anteriores al corte y después falla', () => {
  const whole = encodeGrayJpeg(gradient(), WIDTH, HEIGHT);
  const { dataStart } = parseJpegHeader(whole).firstScan;
  const cut = whole.subarray(0, dataStart + Math.floor((whole.length - dataStart) / 2));

  const complete = rowsUntilFailure(whole);
  const partial = rowsUntilFailure(cut);

  expect(partial.failure).toBeInstanceOf(ImageError);
  expect(partial.rows.length).toBeGreaterThan(0);
  expect(partial.rows.length).toBeLessThan(HEIGHT);
  expect(partial.rows).toEqual(complete.rows.slice(0, partial.rows.length));
});

test('el módulo avisa cuando faltan datos y no lee fuera de ellos', () => {
  const whole = encodeGrayJpeg(gradient(), WIDTH, HEIGHT);
  const { dataStart } = parseJpegHeader(whole).firstScan;
  const module = requireModule(whole.subarray(0, dataStart + 1));

  expect(module.decodeRow()).toBe(false);
  module.release();
});

test('lee los marcadores de reinicio', () => {
  const data = bytesFromBase64(RESTART_RGB);
  const header = parseJpegHeader(data);
  const module = requireModule(data);

  expect(header.tables.restartInterval).toBeGreaterThan(0);
  for (let row = 0; row < header.frame.mcuRows; row++) expect(module.decodeRow()).toBe(true);
  module.release();
});

test('el paso a RGB coincide con la fórmula exacta para cualquier crominancia', () => {
  const data = bytesFromBase64(RESTART_RGB);
  const { frame } = parseJpegHeader(data);
  const module = requireModule(data);
  const [luma, blue, red] = module.planes;
  if (luma === undefined || blue === undefined || red === undefined) {
    throw new Error('Faltan componentes');
  }
  const map = Uint32Array.from({ length: frame.width }, (_, x) => x);
  const layout = chooseChromaLayout(map, map, map);
  const expected = new Uint8Array(frame.width * 3);
  const usable = Math.min(frame.width, blue.length, red.length);
  let worst = 0;
  for (let round = 0; round < 65536 / usable; round++) {
    for (let x = 0; x < usable; x++) {
      const pair = round * usable + x;
      luma[x] = (pair * 7) & 255;
      blue[x] = pair & 255;
      red[x] = pair >> 8;
    }
    convertYcc(expected, 3, layout, luma, 0, blue, 0, red, 0);
    const actual = module.convertRow(0, 0, 0, false);
    for (let at = 0; at < usable * 3; at++) {
      worst = Math.max(worst, Math.abs((actual[at] ?? 0) - (expected[at] ?? 0)));
    }
  }
  module.release();
  expect(worst).toBeLessThanOrEqual(1);
});

test('una fila YCCK sale con las tintas complementadas y el negro tal cual', () => {
  const data = bytesFromBase64(CMYK_BASELINE);
  const { frame } = parseJpegHeader(data);
  const module = requireModule(data);
  const [luma, blue, red, black] = module.planes;
  if (luma === undefined || blue === undefined || red === undefined || black === undefined) {
    throw new Error('Faltan componentes');
  }
  luma.fill(200);
  blue.fill(128);
  red.fill(128);
  for (let x = 0; x < frame.width; x++) black[x] = 3 * x + 1;

  const row = module.convertInkRow(0, 0, 0, 0, false);

  module.release();
  expect([...row]).toEqual(
    Array.from({ length: frame.width }, (_, x) => [55, 55, 55, 3 * x + 1]).flat(),
  );
});
