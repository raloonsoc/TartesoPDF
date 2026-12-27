import { describe, expect, test } from 'bun:test';
import { constants, deflateSync } from 'node:zlib';
import { decodeAscii85 } from '../src/filters/ascii85.ts';
import { decodeAsciiHex } from '../src/filters/ascii-hex.ts';
import { FilterDamageError, FilterError, FilterLimitError } from '../src/filters/filter-error.ts';
import { decodeFlate } from '../src/filters/flate.ts';
import { decodeLzw } from '../src/filters/lzw.ts';
import { undoPredictor } from '../src/filters/predictor.ts';
import { decodeRunLength } from '../src/filters/run-length.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LINE = 'la primera parte del contenido se conserva ';
const TEXT = encoder.encode(LINE.repeat(200));

function salvaged(run: () => Uint8Array): Uint8Array {
  try {
    run();
  } catch (error) {
    if (error instanceof FilterDamageError) return error.salvaged;
    throw error;
  }
  throw new Error('Se esperaba un stream dañado');
}

function expectPrefix(bytes: Uint8Array): void {
  expect(bytes.length).toBeGreaterThan(LINE.length);
  expect(decoder.decode(bytes)).toBe(decoder.decode(TEXT.subarray(0, bytes.length)));
}

describe('Flate dañado', () => {
  test('un stream que acaba en un vaciado sincronizado está completo', () => {
    const flushed = deflateSync(TEXT, { finishFlush: constants.Z_SYNC_FLUSH });

    expect([...flushed.subarray(-4)]).toEqual([0, 0, 255, 255]);
    expect(decodeFlate(flushed, TEXT.length)).toEqual(Buffer.from(TEXT));
  });

  test('un stream truncado conserva lo decodificado', () => {
    const compressed = deflateSync(TEXT, { level: 0 });

    expectPrefix(salvaged(() => decodeFlate(compressed.subarray(0, 500), TEXT.length)));
  });

  test('un stream corrupto conserva lo anterior al daño', () => {
    const first = deflateSync(TEXT, { finishFlush: constants.Z_SYNC_FLUSH });
    const corrupt = Uint8Array.of(...first, 0xff, 0xff, 0xff, 0xff);

    expectPrefix(salvaged(() => decodeFlate(corrupt, TEXT.length * 2)));
  });

  test('el tope de tamaño sigue siendo un error aunque el stream esté truncado', () => {
    const compressed = deflateSync(TEXT);

    expect(() => decodeFlate(compressed.subarray(0, -4), 100)).toThrow(FilterLimitError);
  });
});

test('LZW conserva lo anterior a un código que no existe', () => {
  const codes = [256, 65, 66, 400];
  const bits = codes.map((code) => code.toString(2).padStart(9, '0')).join('');
  const bytes = Uint8Array.from(bits.padEnd(40, '0').match(/.{8}/g) ?? [], (byte) =>
    Number.parseInt(byte, 2),
  );

  expect([...salvaged(() => decodeLzw(bytes, 100, 1))]).toEqual([65, 66]);
});

test.each([
  ['ASCII85', () => decodeAscii85(encoder.encode('9jqo^\x7f'), 100), 'Man '],
  ['ASCIIHex', () => decodeAsciiHex(encoder.encode('4869zz'), 100), 'Hi'],
  ['RunLength', () => decodeRunLength(Uint8Array.of(1, 72, 105, 5, 33), 100), 'Hi!'],
])('%s conserva lo anterior al daño', (_name, run, expected) => {
  expect(decoder.decode(salvaged(run))).toBe(expected);
});

test('sin nada que conservar el daño es un error corriente', () => {
  expect(() => decodeFlate(Uint8Array.of(1, 2, 3), 100)).toThrow(FilterError);
  expect(() => decodeFlate(Uint8Array.of(1, 2, 3), 100)).not.toThrow(FilterDamageError);
});

test('el predictor de un stream dañado conserva sus filas enteras y válidas', () => {
  const parameters = { predictor: 12, colors: 1, bitsPerComponent: 8, columns: 2 };
  const data = Uint8Array.of(0, 1, 2, 2, 1, 1, 9, 9, 9, 0, 5);

  expect([...undoPredictor(data, parameters, true)]).toEqual([1, 2, 2, 3]);
  expect(() => undoPredictor(data, parameters)).toThrow(FilterError);
});
