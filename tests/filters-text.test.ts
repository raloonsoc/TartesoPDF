import { describe, expect, test } from 'bun:test';
import { decodeAscii85 } from '../src/filters/ascii85.ts';
import { decodeAsciiHex } from '../src/filters/ascii-hex.ts';
import { FilterError, FilterLimitError } from '../src/filters/filter-error.ts';
import { decodeLzw } from '../src/filters/lzw.ts';
import { decodeRunLength } from '../src/filters/run-length.ts';
import { encodeAscii85, encodeLzw } from './filter-fixtures.ts';

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text);
const text = (data: Uint8Array) => new TextDecoder('latin1').decode(data);

function pseudoRandom(length: number, alphabet: number): Uint8Array {
  const data = new Uint8Array(length);
  let state = 1;
  for (let index = 0; index < length; index++) {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    data[index] = (state >>> 16) % alphabet;
  }
  return data;
}

describe('ASCIIHex', () => {
  test.each([
    ['con espacios y fin', '48 6f\n6C\t61>', 'Hola'],
    ['sin fin', '486f6c61', 'Hola'],
    ['con un número impar de dígitos', '414>', 'A@'],
    ['que ignora lo que sigue al fin', '41>zz', 'A'],
  ])('decodifica un stream %s', (_description, input, expected) => {
    expect(text(decodeAsciiHex(bytes(input), 100))).toBe(expected);
  });

  test('rechaza un dígito que no es hexadecimal', () => {
    expect(() => decodeAsciiHex(bytes('4g>'), 100)).toThrow(FilterError);
  });

  test('corta en el tope', () => {
    expect(text(decodeAsciiHex(bytes('4142>'), 2))).toBe('AB');
    expect(() => decodeAsciiHex(bytes('414243>'), 2)).toThrow(FilterLimitError);
  });
});

describe('ASCII85', () => {
  test.each([
    ['completo', '9jqo^~>', 'Man '],
    ['con un grupo final parcial', '9jqo~>', 'Man'],
    ['con espacios', '9j qo\r\n^ ~ >', 'Man '],
    ['sin fin', '9jqo^', 'Man '],
    ['con el fin cortado', '9jqo^~', 'Man '],
    ['con la abreviatura z', 'z~>', '\0\0\0\0'],
  ])('decodifica un stream %s', (_description, input, expected) => {
    expect(text(decodeAscii85(bytes(input), 100))).toBe(expected);
  });

  test.each([1, 2, 3, 4, 5, 6, 7, 8])('devuelve los %i bytes originales', (length) => {
    const data = pseudoRandom(length, 256);
    expect(decodeAscii85(encodeAscii85(data), 100)).toEqual(data);
  });

  test('admite el mayor grupo que cabe en 32 bits', () => {
    expect(decodeAscii85(bytes('s8W-!~>'), 4)).toEqual(Uint8Array.of(255, 255, 255, 255));
  });

  test.each([
    ['un grupo que desborda 32 bits', 's8W-"~>'],
    ['un grupo parcial que desborda', 'uu~>'],
    ['un grupo final de un solo carácter', '9jqo^9~>'],
    ['una z dentro de un grupo', '9jz~>'],
    ['un carácter ajeno', '9jqo{~>'],
    ['una tilde suelta', '9jqo^~9jqo^'],
  ])('rechaza %s', (_description, input) => {
    expect(() => decodeAscii85(bytes(input), 100)).toThrow(FilterError);
  });

  test('corta en el tope antes de expandir las z', () => {
    expect(decodeAscii85(bytes('zz~>'), 8)).toHaveLength(8);
    expect(() => decodeAscii85(bytes('zz~>'), 7)).toThrow(FilterLimitError);
  });
});

describe('RunLength', () => {
  test('copia literales y repite bytes hasta el 128', () => {
    const data = Uint8Array.of(2, 1, 2, 3, 254, 9, 128, 0, 7);
    expect(decodeRunLength(data, 100)).toEqual(Uint8Array.of(1, 2, 3, 9, 9, 9));
  });

  test('admite que falte el fin entre dos tramos', () => {
    expect(decodeRunLength(Uint8Array.of(255, 4), 100)).toEqual(Uint8Array.of(4, 4));
  });

  test.each([
    ['un literal cortado', Uint8Array.of(2, 1, 2)],
    ['una repetición sin byte', Uint8Array.of(200)],
  ])('rechaza %s', (_description, data) => {
    expect(() => decodeRunLength(data, 100)).toThrow(FilterError);
  });

  test('corta en el tope antes de repetir', () => {
    expect(decodeRunLength(Uint8Array.of(129, 5, 128), 128)).toHaveLength(128);
    expect(() => decodeRunLength(Uint8Array.of(129, 5, 128), 127)).toThrow(FilterLimitError);
  });
});

describe.each([0, 1] as const)('LZW con /EarlyChange %i', (earlyChange) => {
  test('decodifica el ejemplo de ISO 32000', () => {
    const encoded = Uint8Array.of(0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01);
    expect(text(decodeLzw(encoded, 100, earlyChange))).toBe('-----A---B');
  });

  test.each([
    ['cambian de 9 a 10 bits', pseudoRandom(700, 256)],
    ['llegan a 12 bits y vacían la tabla', pseudoRandom(20_000, 256)],
    ['repiten la cadena que se está creando', new Uint8Array(5000)],
  ])('devuelve los bytes originales cuando los códigos %s', (_description, data) => {
    expect(decodeLzw(encodeLzw(data, { earlyChange }), data.length, earlyChange)).toEqual(data);
  });

  test('sigue decodificando con la tabla llena y sin Clear', () => {
    const data = pseudoRandom(12_000, 256);
    const encoded = encodeLzw(data, { earlyChange, clearWhenFull: false });
    expect(decodeLzw(encoded, data.length, earlyChange)).toEqual(data);
  });

  test('corta en el tope', () => {
    const encoded = encodeLzw(new Uint8Array(5000), { earlyChange });
    expect(() => decodeLzw(encoded, 4999, earlyChange)).toThrow(FilterLimitError);
  });
});

describe.each([
  [0, [255, 512, 1024, 8]],
  [1, [254, 512, 1024, 8]],
] as const)('LZW con /EarlyChange %i y anchuras fijadas a mano', (earlyChange, runs) => {
  test.each([
    [10, 2],
    [11, 3],
    [12, 4],
  ])('pasa a %i bits en el código exacto', (_bits, widths) => {
    const codes: [number, number][] = [[256, 9]];
    const expected: number[] = [];
    for (const [index, count] of runs.slice(0, widths).entries()) {
      const length = index === widths - 1 ? 8 : count;
      for (let item = 0; item < length; item++) {
        const literal = (expected.length * 7) % 256;
        codes.push([literal, 9 + index]);
        expected.push(literal);
      }
    }
    codes.push([257, 8 + widths]);
    expect(decodeLzw(packCodes(codes), 4096, earlyChange)).toEqual(Uint8Array.from(expected));
  });
});

function packCodes(codes: readonly (readonly [number, number])[]): Uint8Array {
  const bits = codes.map(([code, width]) => code.toString(2).padStart(width, '0')).join('');
  return Uint8Array.from({ length: Math.ceil(bits.length / 8) }, (_, index) =>
    Number.parseInt(bits.slice(index * 8, index * 8 + 8).padEnd(8, '0'), 2),
  );
}

describe('LZW', () => {
  test('el valor de /EarlyChange cambia lo que se decodifica', () => {
    const data = pseudoRandom(700, 256);
    const encoded = encodeLzw(data, { earlyChange: 0 });
    let decoded: Uint8Array | undefined;
    try {
      decoded = decodeLzw(encoded, 10_000, 1);
    } catch (error) {
      expect(error).toBeInstanceOf(FilterError);
    }
    expect(decoded).not.toEqual(data);
  });

  test('admite que falte EOD', () => {
    const data = bytes('abcabcabc');
    expect(decodeLzw(encodeLzw(data, { endOfData: false }), 100, 1)).toEqual(data);
  });

  test.each([
    ['un código que aún no existe', Uint8Array.of(0x80, 0x10, 0x65, 0x80)],
    ['una cadena sin byte anterior', Uint8Array.of(0x80, 0x40, 0x80)],
  ])('rechaza %s', (_description, data) => {
    expect(() => decodeLzw(data, 100, 1)).toThrow(FilterError);
  });
});
