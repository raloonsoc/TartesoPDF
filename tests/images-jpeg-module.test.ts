import { expect, test } from 'bun:test';
import { ImageError } from '../src/images/image-error.ts';
import { decodeJpeg } from '../src/images/jpeg.ts';
import { chooseChromaLayout, convertYcc } from '../src/images/jpeg-color.ts';
import { idctAveragedBlock, idctBlock } from '../src/images/jpeg-idct.ts';
import { openJpegModule } from '../src/images/jpeg-module.ts';
import { parseJpegHeader } from '../src/images/jpeg-parse.ts';
import { fullScale } from '../src/images/jpeg-scale.ts';
import { encodeGrayJpeg } from './cold/jpeg-encoder.ts';
import { buildFlatJpeg } from './jpeg-flat.ts';
import {
  BASELINE_CHECKS_420,
  bytesFromBase64,
  CMYK_BASELINE,
  RESTART_RGB,
} from './jpeg-fixtures.ts';

const WIDTH = 40;
const HEIGHT = 64;
const MAX_CODEC_ERROR = 2;
const CLIPPED_ERROR = 4;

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
  const header = parseJpegHeader(data);
  const module = openJpegModule(data, header, fullScale(header.frame));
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

test('un JPEG con demasiados bloques se rechaza antes de decodificar su primera fila', () => {
  const width = 65_535;
  const height = 32_768;
  const flat = buildFlatJpeg([128, 128, 128]);
  const frame = flat.findIndex((byte, index) => byte === 0xff && flat[index + 1] === 0xc0);
  const header = flat.slice(0, -2);
  header.set([height >> 8, height & 0xff, width >> 8, width & 0xff], frame + 5);
  const rowBytes = Math.ceil((8192 * 3 * 5) / 8);
  const bytes = new Uint8Array(header.length + rowBytes);
  bytes.set(header);

  expect(() => decodeJpeg(bytes).rows().next()).toThrow(
    new ImageError('Trabajo de decodificación JPEG excesivo'),
  );
});

function noise(width: number, height: number): Uint8Array {
  let seed = 7;
  return Uint8Array.from({ length: width * height }, () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return 64 + ((seed >> 8) % 128);
  });
}

function blockMean(
  rows: readonly Uint8Array[],
  x: number,
  y: number,
  factor: number,
  channels: number,
  channel: number,
): number {
  let sum = 0;
  for (let row = y * factor; row < (y + 1) * factor; row++) {
    for (let column = x * factor; column < (x + 1) * factor; column++) {
      sum += rows[row]?.[column * channels + channel] ?? 0;
    }
  }
  return sum / factor ** 2;
}

function expectMeans(data: Uint8Array, halvings: number, tolerance: number): void {
  const whole = decodeJpeg(data);
  const reduced = whole.averaged(halvings);
  if (reduced === undefined) throw new Error('El JPEG no se deja promediar');
  const rows = [...{ [Symbol.iterator]: () => whole.rows() }];
  const means = [...{ [Symbol.iterator]: () => reduced.rows() }];
  const factor = 2 ** halvings;
  expect(means).toHaveLength(Math.ceil(whole.height / factor));
  const { components } = whole;
  for (let y = 0; (y + 1) * factor <= whole.height; y++) {
    for (let x = 0; (x + 1) * factor <= whole.width; x++) {
      for (let channel = 0; channel < components; channel++) {
        const expected = blockMean(rows, x, y, factor, components, channel);
        const actual = means[y]?.[x * components + channel] ?? -1;
        expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
      }
    }
  }
}

test.each([1, 2, 3])(
  'al reducir un JPEG %i veces a la mitad cada muestra es la media de las que sustituye',
  (halvings) => {
    expectMeans(encodeGrayJpeg(noise(WIDTH, HEIGHT), WIDTH, HEIGHT), halvings, 1);
    expectMeans(bytesFromBase64(RESTART_RGB), halvings, MAX_CODEC_ERROR);
  },
);

test('con la crominancia a la mitad, la luminosidad también se promedia', () => {
  const luma = (row: Uint8Array | undefined, x: number): number =>
    0.299 * (row?.[3 * x] ?? 0) + 0.587 * (row?.[3 * x + 1] ?? 0) + 0.114 * (row?.[3 * x + 2] ?? 0);
  const whole = decodeJpeg(bytesFromBase64(BASELINE_CHECKS_420));
  const reduced = whole.averaged(1);
  const rows = [...{ [Symbol.iterator]: () => whole.rows() }];
  const means = [...{ [Symbol.iterator]: () => reduced?.rows() ?? whole.rows() }];

  expect(means).toHaveLength(16);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const cell = [rows[2 * y], rows[2 * y + 1]];
      const expected = cell.reduce((sum, row) => sum + luma(row, 2 * x) + luma(row, 2 * x + 1), 0);
      expect(Math.abs(luma(means[y], x) - expected / 4)).toBeLessThanOrEqual(CLIPPED_ERROR);
    }
  }
});

test('un JPEG de medidas que no son múltiplo del factor conserva su extensión exacta', () => {
  const reduced = decodeJpeg(encodeGrayJpeg(noise(37, 21), 37, 21)).averaged(2);

  expect(reduced).toMatchObject({ width: 10, height: 6 });
  expect(reduced?.extent).toEqual({ left: 0, top: 0, width: 9.25, height: 5.25 });
});

test('sin el módulo, un bloque reducido vale lo mismo', () => {
  const coefficients = new Int16Array(64);
  for (let index = 0; index < 64; index++) coefficients[index] = ((index * 37) % 23) - 11;
  const quantization = new Uint16Array(64).fill(6);
  const whole = new Uint8Array(64);
  const reduced = new Uint8Array(8);

  idctBlock(coefficients, 0, quantization, whole, 8, 0, 0);
  idctAveragedBlock(coefficients, 0, quantization, 4, 2, reduced, 4, 0, 0);

  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 4; x++) {
      let sum = 0;
      for (let row = y * 4; row < y * 4 + 4; row++) {
        sum += (whole[row * 8 + x * 2] ?? 0) + (whole[row * 8 + x * 2 + 1] ?? 0);
      }
      expect(reduced[y * 4 + x]).toBe(Math.round(sum / 8));
    }
  }
});
