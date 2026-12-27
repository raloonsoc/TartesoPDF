import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import type { PdfDictionary, PdfObject } from '../src/cos/objects.ts';
import { PdfError, PdfUnrecoverableError } from '../src/cos/pdf-error.ts';
import { decodeStream, decodeStreamForImage } from '../src/cos/stream-decoder.ts';
import { encodeAscii85, encodeLzw } from './filter-fixtures.ts';

const encoder = new TextEncoder();
const original = encoder.encode('Tartessos '.repeat(200));

const name = (value: string): PdfObject => ({ kind: 'name', value });
const array = (...items: PdfObject[]): PdfObject => ({ kind: 'array', items });
const dictionaryOf = (entries: Record<string, PdfObject>): PdfDictionary => ({
  kind: 'dictionary',
  entries: new Map(Object.entries(entries)),
});
const identity = (value: PdfObject) => value;

function decode(data: Uint8Array, entries: Record<string, PdfObject>, limit = 1 << 20) {
  return decodeStream(data, dictionaryOf(entries), identity, limit);
}

function encodeHex(data: Uint8Array): Uint8Array {
  return encoder.encode(`${Buffer.from(data).toString('hex')}>`);
}

describe('cadenas de filtros', () => {
  test('cada etapa queda limitada al saldo que deja la anterior', () => {
    const data = encodeHex(encodeHex(original));
    const entries = dictionaryOf({
      Filter: array(name('ASCIIHexDecode'), name('ASCIIHexDecode')),
    });

    const charge = () => original.length - 1;

    expect(() => decodeStream(data, entries, identity, 1 << 20, false, { charge })).toThrow(/tope/);
  });

  test.each([
    ['ASCII85 y Flate', 'ASCII85Decode', 'FlateDecode', encodeAscii85(deflateSync(original))],
    ['ASCIIHex y LZW', 'ASCIIHexDecode', 'LZWDecode', encodeHex(encodeLzw(original))],
    [
      'RunLength y ASCII85',
      'RunLengthDecode',
      'ASCII85Decode',
      Uint8Array.of(...[...splitLiterals(encodeAscii85(original))], 128),
    ],
  ])('devuelve los bytes originales con %s', (_description, first, second, data) => {
    expect(decode(data, { Filter: array(name(first), name(second)) })).toEqual(original);
  });

  test.each(['ASCIIHexDecode', 'ASCII85Decode', 'RunLengthDecode', 'LZWDecode', 'FlateDecode'])(
    'aplica el tope a la salida intermedia de %s',
    (filter) => {
      const encoded: Record<string, Uint8Array> = {
        ASCIIHexDecode: encodeHex(encoder.encode('00000000>')),
        ASCII85Decode: encoder.encode('zzzz~>'),
        RunLengthDecode: Uint8Array.of(129, 0x3e, 128),
        LZWDecode: encodeLzw(encoder.encode('>'.repeat(64))),
        FlateDecode: deflateSync(encoder.encode('>'.repeat(64))),
      };
      const data = encoded[filter] ?? new Uint8Array();
      expect(() =>
        decode(data, { Filter: array(name(filter), name('ASCIIHexDecode')) }, 8),
      ).toThrow(PdfUnrecoverableError);
    },
  );

  test('un filtro roto cuesta solo ese objeto', () => {
    const broken = () => decode(encoder.encode('xx>'), { Filter: name('ASCIIHexDecode') });
    expect(broken).toThrow(PdfError);
    expect(broken).not.toThrow(PdfUnrecoverableError);
  });

  test.each([
    ['AHx', encodeHex(original)],
    ['A85', encodeAscii85(original)],
    ['LZW', encodeLzw(original)],
    ['Fl', deflateSync(original)],
    ['RL', Uint8Array.of(...splitLiterals(original), 128)],
  ])('admite la abreviatura /%s en cualquier stream', (filter, data) => {
    expect(decode(data, { Filter: name(filter) })).toEqual(original);
  });

  test('admite la abreviatura /DCT en un stream de imagen', () => {
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
    const dictionary = dictionaryOf({ Filter: name('DCT') });
    expect(decodeStreamForImage(jpeg, dictionary, identity, 100)).toMatchObject({ kind: 'dct' });
  });
});

describe('LZW en un stream', () => {
  const data = Uint8Array.from({ length: 3000 }, (_, index) => (index * index) % 251);

  test.each([0, 1] as const)('devuelve los bytes originales con /EarlyChange %i', (earlyChange) => {
    const encoded = encodeLzw(data, { earlyChange });
    const parameters = dictionaryOf({ EarlyChange: earlyChange });
    expect(decode(encoded, { Filter: name('LZWDecode'), DecodeParms: parameters })).toEqual(data);
  });

  test('usa /EarlyChange 1 por defecto', () => {
    expect(decode(encodeLzw(data), { Filter: name('LZWDecode') })).toEqual(data);
  });

  test('rechaza otro valor de /EarlyChange', () => {
    const parameters = dictionaryOf({ EarlyChange: 2 });
    expect(() =>
      decode(encodeLzw(data), { Filter: name('LZWDecode'), DecodeParms: parameters }),
    ).toThrow('/EarlyChange');
  });

  test('deshace el predictor de /DecodeParms', () => {
    const encoded = encodeLzw(Uint8Array.of(2, 10, 20, 2, 1, 1));
    const parameters = dictionaryOf({ Predictor: 12, Columns: 2 });
    expect(decode(encoded, { Filter: name('LZWDecode'), DecodeParms: parameters })).toEqual(
      Uint8Array.of(10, 20, 11, 21),
    );
  });
});

test.each(['ASCII85Decode', 'ASCIIHexDecode'])('entrega el JPEG que hay detrás de %s', (filter) => {
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
  const data = filter === 'ASCII85Decode' ? encodeAscii85(jpeg) : encodeHex(jpeg);
  const dictionary = dictionaryOf({ Filter: array(name(filter), name('DCTDecode')) });
  expect(decodeStreamForImage(data, dictionary, identity, 100)).toEqual({
    kind: 'dct',
    data: jpeg,
    colorTransform: undefined,
  });
});

function splitLiterals(data: Uint8Array): number[] {
  const output: number[] = [];
  for (let start = 0; start < data.length; start += 128) {
    const run = data.subarray(start, start + 128);
    output.push(run.length - 1, ...run);
  }
  return output;
}

describe('filtros de imagen en blanco y negro', () => {
  const data = Uint8Array.of(1, 2, 3);

  test('entrega CCITTFaxDecode sin decodificar con sus valores por defecto', () => {
    expect(
      decodeStreamForImage(data, dictionaryOf({ Filter: name('CCF') }), identity, 100),
    ).toEqual({
      kind: 'ccitt',
      data,
      parameters: {
        k: 0,
        endOfLine: false,
        encodedByteAlign: false,
        columns: 1728,
        rows: 0,
        endOfBlock: true,
        blackIs1: false,
      },
    });
  });

  test('lee los /DecodeParms de CCITTFaxDecode y rechaza los que no son booleanos', () => {
    const read = (entries: Record<string, PdfObject>) =>
      decodeStreamForImage(
        data,
        dictionaryOf({ Filter: name('CCITTFaxDecode'), DecodeParms: dictionaryOf(entries) }),
        identity,
        100,
      );

    expect(read({ K: -1, Columns: 8, BlackIs1: true })).toMatchObject({
      parameters: { k: -1, columns: 8, blackIs1: true },
    });
    expect(() => read({ BlackIs1: 1 })).toThrow('/BlackIs1');
    expect(() => read({ DamagedRowsBeforeError: name('x') })).not.toThrow();
  });

  test('entrega JBIG2Decode con la referencia a sus segmentos comunes', () => {
    const parameters = dictionaryOf({ JBIG2Globals: 7 });
    const dictionary = dictionaryOf({ Filter: name('JBIG2Decode'), DecodeParms: parameters });

    expect(decodeStreamForImage(data, dictionary, identity, 100)).toEqual({
      kind: 'jbig2',
      data,
      globals: 7,
    });
  });
});
