import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { FilterError } from '../src/filters/filter-error.ts';
import { decodeFlate } from '../src/filters/flate.ts';
import { undoPredictor } from '../src/filters/predictor.ts';

describe('Flate', () => {
  const data = Uint8Array.of(10, 20, 30, 40);
  const compressed = deflateSync(data);

  test('descomprime un stream completo', () => {
    expect([...decodeFlate(compressed, 100)]).toEqual([10, 20, 30, 40]);
  });

  test('ignora los bytes que siguen al fin del stream', () => {
    expect([...decodeFlate(Uint8Array.of(...compressed, 255, 0), 100)]).toEqual([...data]);
  });

  test.each([
    ['truncado', compressed.subarray(0, -1), 'Z_BUF_ERROR'],
    ['corrupto', Uint8Array.of(0, ...compressed.subarray(1)), 'Z_DATA_ERROR'],
  ])('conserva la causa de un stream %s', (_description, input, code) => {
    expect(() => decodeFlate(input, 100)).toThrow(FilterError);
    expect(() => decodeFlate(input, 100)).toThrow(
      expect.objectContaining({
        cause: expect.objectContaining({ code }),
      }),
    );
  });

  test('admite una salida que ocupa exactamente el tope', () => {
    expect([...decodeFlate(compressed, 4)]).toEqual([...data]);
  });

  test('identifica el tope cuando la salida lo supera', () => {
    expect(() => decodeFlate(compressed, 3)).toThrow(FilterError);
    expect(() => decodeFlate(compressed, 3)).toThrow(/3 bytes/);
  });

  test('propaga un error ajeno a la descompresión', () => {
    expect(() => decodeFlate(compressed, -1)).toThrow(
      expect.objectContaining({
        code: 'ERR_OUT_OF_RANGE',
      }),
    );
  });
});

describe('Predictores', () => {
  const grayscale = { predictor: 15, colors: 1, bitsPerComponent: 8, columns: 4 };

  test('el predictor 1 devuelve la entrada sin comprobar los demás parámetros', () => {
    const data = Uint8Array.of(42);
    expect(undoPredictor(data, { predictor: 1, colors: 0, bitsPerComponent: 0, columns: 0 })).toBe(
      data,
    );
  });

  test('PNG aplica la etiqueta de cada fila y usa ceros encima de la primera', () => {
    const data = Uint8Array.of(
      2,
      10,
      20,
      30,
      40,
      0,
      40,
      60,
      50,
      55,
      4,
      0,
      10,
      20,
      5,
      3,
      10,
      20,
      30,
      40,
    );
    const original = data.slice();
    expect(undoPredictor(data, { ...grayscale, predictor: 10 })).toEqual(
      Uint8Array.of(10, 20, 30, 40, 40, 60, 50, 55, 40, 70, 80, 85, 30, 70, 105, 135),
    );
    expect(data).toEqual(original);
  });

  test('PNG Sub suma los bytes del píxel anterior con tres colores', () => {
    const data = Uint8Array.of(1, 200, 80, 10, 90, 8, 2, 10, 50, 240);
    const parameters = { ...grayscale, columns: 3, colors: 3 };
    expect(undoPredictor(data, parameters)).toEqual(
      Uint8Array.of(200, 80, 10, 34, 88, 12, 44, 138, 252),
    );
  });

  test('PNG calcula el ancho en bytes de un píxel empaquetado', () => {
    const data = Uint8Array.of(1, 0x12, 0x30, 0x33);
    const parameters = { ...grayscale, columns: 2, colors: 3, bitsPerComponent: 4 };
    expect(undoPredictor(data, parameters)).toEqual(Uint8Array.of(0x12, 0x30, 0x45));
  });

  test('TIFF de 8 bits suma el componente homónimo sin cruzar filas ni modificar la entrada', () => {
    const data = Uint8Array.of(250, 20, 30, 10, 200, 1, 5, 6, 7, 8, 9, 10);
    const original = data.slice();
    const parameters = { ...grayscale, predictor: 2, colors: 3, columns: 2 };
    expect(undoPredictor(data, parameters)).toEqual(
      Uint8Array.of(250, 20, 30, 4, 220, 31, 5, 6, 7, 13, 15, 17),
    );
    expect(data).toEqual(original);
  });

  test('TIFF de 16 bits propaga el acarreo y desborda al completar la palabra', () => {
    const data = Uint8Array.of(0x01, 0xff, 0x00, 0x02, 0xfe, 0x00);
    const parameters = { ...grayscale, predictor: 2, bitsPerComponent: 16, columns: 3 };
    expect(undoPredictor(data, parameters)).toEqual(
      Uint8Array.of(0x01, 0xff, 0x02, 0x01, 0x00, 0x01),
    );
  });

  test.each([
    [1, Uint8Array.of(0xb6), Uint8Array.of(0xd6)],
    [2, Uint8Array.of(0xed), Uint8Array.of(0xd1)],
    [4, Uint8Array.of(0xe7, 0x9b), Uint8Array.of(0xe5, 0xeb)],
  ])(
    'TIFF de %i bits reconstruye las muestras y conserva el relleno',
    (bitsPerComponent, data, expected) => {
      const parameters = { ...grayscale, predictor: 2, bitsPerComponent, columns: 3 };
      expect(undoPredictor(data, parameters)).toEqual(expected);
    },
  );

  test.each([
    { predictor: 3 },
    { predictor: 9 },
    { predictor: 10.5 },
    { predictor: 16 },
    { colors: 0 },
    { colors: 1.5 },
    { colors: 33 },
    { bitsPerComponent: 3 },
    { columns: 0 },
    { columns: 1.5 },
    { columns: Infinity },
    { columns: Number.MAX_SAFE_INTEGER + 1 },
    { columns: Number.MAX_SAFE_INTEGER, colors: 32, bitsPerComponent: 16 },
  ])('rechaza parámetros inválidos %j', (invalid) => {
    expect(() => undoPredictor(new Uint8Array(), { ...grayscale, ...invalid })).toThrow(
      FilterError,
    );
  });

  test.each([2, 15])('el predictor %i rechaza filas incompletas', (predictor) => {
    expect(() => undoPredictor(Uint8Array.of(0, 1), { ...grayscale, predictor })).toThrow(
      FilterError,
    );
  });

  test.each([2, 15])(
    'el predictor %i comprueba las filas antes de reservar su memoria',
    (predictor) => {
      const parameters = { ...grayscale, predictor, columns: 2 ** 48 };
      expect(() => undoPredictor(Uint8Array.of(0), parameters)).toThrow(FilterError);
      expect(undoPredictor(new Uint8Array(), parameters)).toEqual(new Uint8Array());
    },
  );

  test('PNG rechaza una etiqueta de fila desconocida', () => {
    expect(() => undoPredictor(Uint8Array.of(5, 0, 0, 0, 0), grayscale)).toThrow(FilterError);
  });
});
