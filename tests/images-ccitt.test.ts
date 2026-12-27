import { expect, test } from 'bun:test';
import { type CcittParameters, decodeCcitt } from '../src/images/ccitt.ts';
import { createCodingLines } from '../src/images/ccitt-rows.ts';
import { ImageError } from '../src/images/image-error.ts';
import {
  bitsToBytes,
  fromBase64,
  noiseRows,
  NOISE_G3_1D,
  NOISE_G3_1D_FILL,
  NOISE_G3_2D,
  NOISE_G3_2D_FILL,
  NOISE_G4,
  packRows,
  runLengthRows,
  RUNS_G3_1D,
} from './ccitt-fixtures.ts';

const DEFAULTS: CcittParameters = {
  k: 0,
  endOfLine: false,
  encodedByteAlign: false,
  columns: 1728,
  rows: 0,
  endOfBlock: true,
  blackIs1: false,
};

const NOISE = packRows(noiseRows(137, 64), 137);

function decode(data: Uint8Array, height: number, parameters: Partial<CcittParameters>) {
  return decodeCcitt(data, { ...DEFAULTS, ...parameters }, height);
}

test('decodifica todas las carreras blancas y negras de la T.4', () => {
  const rows = runLengthRows(5200);
  const result = decode(fromBase64(RUNS_G3_1D), rows.length, { columns: 5200 });

  expect(result.problem).toBeUndefined();
  expect(Buffer.from(result.bitmap.data).equals(Buffer.from(packRows(rows, 5200)))).toBe(true);
});

test.each([
  ['G3 1-D con EOL', NOISE_G3_1D, { k: 0, endOfLine: true }],
  ['G3 1-D con relleno', NOISE_G3_1D_FILL, { k: 0, endOfLine: true, encodedByteAlign: true }],
  ['G3 2-D', NOISE_G3_2D, { k: 4, endOfLine: true }],
  ['G3 2-D con relleno', NOISE_G3_2D_FILL, { k: 4, encodedByteAlign: true, endOfLine: true }],
  ['G3 con EOL sin declarar', NOISE_G3_1D, { k: 0 }],
  [
    'G3 1-D con relleno sin declarar /EndOfLine',
    NOISE_G3_1D_FILL,
    { k: 0, encodedByteAlign: true },
  ],
  [
    'G3 2-D con relleno sin declarar /EndOfLine',
    NOISE_G3_2D_FILL,
    { k: 4, encodedByteAlign: true },
  ],
  ['G4', NOISE_G4, { k: -1 }],
])('la variante %s da el mismo dibujo', (_name, data, parameters) => {
  const result = decode(fromBase64(data), 64, { columns: 137, ...parameters });

  expect(result.problem).toBeUndefined();
  expect(result.rows).toBe(64);
  expect([...result.bitmap.data]).toEqual([...NOISE]);
});

test('lee la extensión a modo sin comprimir de la T.4 y la T.6', () => {
  const oneDimensional = bitsToBytes('000000001111 1 01 000001 0000001 1 11');
  const twoDimensional = bitsToBytes('0000001111 1 01 000001 0000001 1 1');
  const expected = [0b10100000, 0b11000000];

  expect([...decode(oneDimensional, 1, { columns: 10 }).bitmap.data]).toEqual(expected);
  expect([...decode(twoDimensional, 1, { columns: 10, k: -1 }).bitmap.data]).toEqual(expected);
});

test('respeta las filas alineadas a byte sin marcas de fin de línea', () => {
  const data = bitsToBytes('1000 11 00' + '00110101 010 1011 0' + '1000 11 00');
  const result = decode(data, 3, { columns: 5, encodedByteAlign: true, endOfBlock: false });

  expect([...result.bitmap.data]).toEqual([0b00011000, 0b10000000, 0b00011000]);
});

test('para en el EOFB y deja en blanco las filas que faltan', () => {
  const data = bitsToBytes('001 1000 11 000000000001 000000000001 1111111 11111111');
  const result = decode(data, 3, { columns: 5, k: -1 });

  expect([...result.bitmap.data]).toEqual([0b00011000, 0, 0]);
  expect(result.rows).toBe(1);
  expect(result.problem).toBeUndefined();
  expect(result.bytesRead).toBe(5);
});

test('para en el RTC de grupo 3', () => {
  const eol = '000000000001';
  const data = bitsToBytes(`1000 11 ${eol.repeat(6)} 1000 11`);
  const result = decode(data, 2, { columns: 5 });

  expect([...result.bitmap.data]).toEqual([0b00011000, 0]);
  expect(result.problem).toBeUndefined();
});

test('con datos truncados conserva las filas buenas y rellena de blanco', () => {
  const data = fromBase64(NOISE_G4);
  const result = decode(data.subarray(0, data.length >> 1), 64, { columns: 137, k: -1 });

  expect(result.problem).toContain('CCITT');
  expect(result.rows).toBeGreaterThan(4);
  expect(result.rows).toBeLessThan(64);
  const bytes = result.rows * 18;
  expect([...result.bitmap.data.subarray(0, bytes)]).toEqual([...NOISE.subarray(0, bytes)]);
  expect(result.bitmap.data.subarray(bytes).every((byte) => byte === 0)).toBe(true);
});

const EOL = '000000000001';
const GOOD_ROW = `${EOL} 1000 11`;
const DAMAGED = bitsToBytes(`${GOOD_ROW} ${EOL} 1110 ${GOOD_ROW}`);
const REPEATED = [0b00011000, 0b00011000, 0b00011000];

test.each([
  ['declarando /EndOfLine', { endOfLine: true }],
  ['sin declarar /EndOfLine', {}],
])('con marcas de fin de línea recupera las filas tras una dañada %s', (_name, parameters) => {
  const result = decode(DAMAGED, 3, { columns: 5, ...parameters });

  expect([...result.bitmap.data]).toEqual(REPEATED);
  expect(result.rows).toBe(3);
  expect(result.problem).toContain('CCITT');
});

test('sin marcas de fin de línea para en la fila dañada', () => {
  const result = decode(bitsToBytes('1000 11 1110 1000 11'), 3, { columns: 5 });

  expect(result.rows).toBe(1);
  expect(result.problem).toContain('CCITT');
});

test.each([0, -1, 4])('alinea las filas sin EOL aunque se declare /EndOfLine con /K %i', (k) => {
  const group4 = bitsToBytes('001 1011 011 000000 11 000000');
  const group3 = bitsToBytes('1000 11 00 00110101 010 1011 0');
  const mixed = bitsToBytes('1 1000 11 0 1 1000 11 0');
  const data = k === -1 ? group4 : k === 0 ? group3 : mixed;
  const columns = k === -1 ? 8 : 5;
  const result = decode(data, 2, {
    k,
    columns,
    endOfLine: true,
    encodedByteAlign: true,
    endOfBlock: false,
  });
  const expected = k === -1 ? [0x0f, 0x0f] : k === 0 ? [0x18, 0x80] : [0x18, 0x18];

  expect(result.problem).toBeUndefined();
  expect([...result.bitmap.data]).toEqual(expected);
});

test('admite una imagen de salida del tamaño de un A0 a 600 ppp', () => {
  const data = new Uint8Array(28_087).fill(0xff);
  const result = decode(data, 28_087, {
    k: -1,
    columns: 19_866,
    encodedByteAlign: true,
    endOfBlock: false,
  });

  expect(result.problem).toBeUndefined();
  expect(result.rows).toBe(28_087);
}, 30_000);

test('rechaza columnas o alturas fuera de los límites', () => {
  expect(() => decode(new Uint8Array(4), 1, { columns: 0 })).toThrow(ImageError);
  expect(() => decode(new Uint8Array(4), 1, { columns: 100_000 })).toThrow(ImageError);
  expect(() => decode(new Uint8Array(4), 65_535, { columns: 65_535 })).toThrow(ImageError);
});

test('resincroniza en marcas con relleno sin declarar /EndOfLine', () => {
  const filled = `0000${EOL}`;
  const good = `${filled}10001100`;
  const data = bitsToBytes(`${good}${filled}11100000${good}${good}`);
  const result = decode(data, 4, { columns: 5, encodedByteAlign: true });

  expect([...result.bitmap.data]).toEqual([0b00011000, 0b00011000, 0b00011000, 0b00011000]);
  expect(result.rows).toBe(4);
});

test('sin marcas no toma por una el relleno seguido de un código largo de blancos', () => {
  const row = '000000010010 01100100 00101001 000101 000000'.replaceAll(' ', '');
  const result = decode(bitsToBytes(row.repeat(3)), 3, {
    columns: 2480,
    encodedByteAlign: true,
    endOfBlock: false,
  });
  const line = new Uint8Array(310);
  line[309] = 0xff;

  expect(result.problem).toBeUndefined();
  expect(Buffer.from(result.bitmap.data).equals(Buffer.concat([line, line, line]))).toBe(true);
});

test('las filas dañadas seguidas no reservan líneas nuevas', () => {
  const damaged = `${EOL} 1110 `;
  const data = bitsToBytes(`${GOOD_ROW} ${damaged.repeat(4)}${GOOD_ROW}`);
  const lines = createCodingLines(5);
  const owned = new Set([lines.current, lines.previous]);
  const parameters = { ...DEFAULTS, columns: 5 };

  const result = decodeCcitt(data, parameters, 6, undefined, undefined, lines);

  expect(result.rows).toBe(6);
  expect(owned.has(lines.current) && owned.has(lines.previous)).toBe(true);
});
