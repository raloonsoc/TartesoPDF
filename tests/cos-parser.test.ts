import { expect, test } from 'bun:test';
import { Lexer, type Token } from '../src/cos/lexer.ts';
import { ObjectParser } from '../src/cos/object-parser.ts';
import type { PdfObject } from '../src/cos/objects.ts';
import { PdfError } from '../src/cos/pdf-error.ts';

function lexer(source: string, position?: number): Lexer {
  return new Lexer(new TextEncoder().encode(source), position);
}

function tokens(source: string): Token[] {
  const input = lexer(source);
  const result: Token[] = [];
  for (let token = input.nextToken(); token.kind !== 'end'; token = input.nextToken()) {
    result.push(token);
  }
  return result;
}

test('salta espacios y comentarios y permite recolocar el cursor', () => {
  const input = lexer('abc\0\t\n\f\r % comentario\r\n[]% hasta el final', 3);
  expect(input.nextToken()).toEqual({ kind: 'array-open' });
  expect(input.nextToken()).toEqual({ kind: 'array-close' });
  expect(input.nextToken()).toEqual({ kind: 'end' });
  input.position = 0;
  expect(input.nextToken()).toEqual({ kind: 'keyword', value: 'abc' });
  expect(input.position).toBe(3);
});

test('distingue enteros, reales y palabras que se parecen a números', () => {
  expect(tokens('+12 -3 .5 4. -.002 +.5 1e3 123abc . + --1 0.1.2')).toEqual([
    { kind: 'number', value: 12, isInteger: true },
    { kind: 'number', value: -3, isInteger: true },
    { kind: 'number', value: 0.5, isInteger: false },
    { kind: 'number', value: 4, isInteger: false },
    { kind: 'number', value: -0.002, isInteger: false },
    { kind: 'number', value: 0.5, isInteger: false },
    ...['1e3', '123abc', '.', '+', '--1', '0.1.2'].map(
      (value): Token => ({ kind: 'keyword', value }),
    ),
  ]);
});

test('rechaza un número infinito e indica su desplazamiento', () => {
  expect(() => lexer(`  ${'9'.repeat(400)}`).nextToken()).toThrow(
    new PdfError('Número fuera de rango', 2),
  );
});

test('lee nombres vacíos y decodifica escapes completos como bytes Latin-1', () => {
  const input = new Lexer(Uint8Array.of(0x2f, 0x80, 0xa0, 0xff));
  expect(input.nextToken()).toEqual({ kind: 'name', value: '\x80\xa0\xff' });
  expect(tokens('/ /#20#2f#e9#00 /#x0#2# /#23ab')).toEqual([
    { kind: 'name', value: '' },
    { kind: 'name', value: ' /é\0' },
    { kind: 'name', value: '#x0#2#' },
    { kind: 'name', value: '#ab' },
  ]);
});

test('lee palabras y nombres grandes sin agotar la pila', () => {
  const word = 'a'.repeat(200_000);
  expect(tokens(`${word}/${word}#2f`)).toEqual([
    { kind: 'keyword', value: word },
    { kind: 'name', value: `${word}/` },
  ]);
});

test('distingue diccionarios, cadenas hexadecimales y llaves sueltas', () => {
  expect(tokens('<< < 0a\tB\nC\r\f\0d > <f> <> >>{}')).toEqual([
    { kind: 'dictionary-open' },
    { kind: 'string', bytes: Uint8Array.of(0x0a, 0xbc, 0xd0) },
    { kind: 'string', bytes: Uint8Array.of(0xf0) },
    { kind: 'string', bytes: Uint8Array.of() },
    { kind: 'dictionary-close' },
    { kind: 'keyword', value: '{' },
    { kind: 'keyword', value: '}' },
  ]);
});

test('rechaza hexadecimal inválido, cadenas truncadas y cierres sueltos', () => {
  for (const [source, position] of [
    ['<0g>', 2],
    ['  <a', 2],
    ['  (a', 2],
    ['  (a\\', 2],
    [' )', 1],
    [' >', 1],
  ] satisfies [string, number][]) {
    const input = lexer(source);
    expect(() => input.nextToken()).toThrow(PdfError);
    expect(() => lexer(source).nextToken()).toThrow(new RegExp(`byte ${position}\\b`));
    expect(input.position).toBeGreaterThan(position);
  }
});

test('equilibra paréntesis y decodifica los escapes de las cadenas literales', () => {
  expect(tokens(String.raw`(a(b)c\n\r\t\b\f\(\)\\\1\12\123\777\400\q)`)).toEqual([
    {
      kind: 'string',
      bytes: Uint8Array.of(
        97,
        40,
        98,
        41,
        99,
        10,
        13,
        9,
        8,
        12,
        40,
        41,
        92,
        1,
        10,
        83,
        255,
        0,
        113,
      ),
    },
  ]);
});

test('normaliza los finales de línea literales y omite las continuaciones', () => {
  expect(tokens('(a\rb\r\nc\nd\\\re\\\r\nf\\\ng)')).toEqual([
    { kind: 'string', bytes: new TextEncoder().encode('a\nb\nc\ndefg') },
  ]);
});

test('rechaza un millón de paréntesis abiertos sin agotar la pila', () => {
  expect(() => lexer('('.repeat(1_000_000)).nextToken()).toThrow(PdfError);
});

function parser(source: string): ObjectParser {
  return new ObjectParser(lexer(source));
}

test('lee objetos directos y comparte el cursor con el lector léxico', () => {
  const input = lexer('xref  [null true false (a) /B .5] trailer');
  const objects = new ObjectParser(input);
  expect(input.nextToken()).toEqual({ kind: 'keyword', value: 'xref' });
  expect(objects.parseObject()).toEqual({
    kind: 'array',
    items: [
      null,
      true,
      false,
      { kind: 'string', bytes: Uint8Array.of(97) },
      { kind: 'name', value: 'B' },
      0.5,
    ],
  });
  expect(objects.position).toBe(33);
  expect(input.nextToken()).toEqual({ kind: 'keyword', value: 'trailer' });
});

test('solo reconoce referencias con dos enteros sin signo y la palabra R', () => {
  expect(parser('[0001 % objeto\n 002 R 1 2 3]').parseObject()).toEqual({
    kind: 'array',
    items: [{ kind: 'reference', objectNumber: 1, generation: 2 }, 1, 2, 3],
  });
  for (const [pair, first, second] of [
    ['+1 2', 1, 2],
    ['-0 2', -0, 2],
    ['1 +2', 1, 2],
    ['1 -0', 1, -0],
    ['1. 2', 1, 2],
    ['1 2.', 1, 2],
  ] satisfies [string, number, number][]) {
    const input = parser(`${pair} R`);
    expect(input.parseObject()).toBe(first);
    expect(input.position).toBe(pair.indexOf(' '));
    expect(input.parseObject()).toBe(second);
    expect(() => input.parseObject()).toThrow(PdfError);
  }
  const input = parser('1 2 Regex');
  expect(input.parseObject()).toBe(1);
  expect(input.parseObject()).toBe(2);
  expect(() => input.parseObject()).toThrow(PdfError);
});

test('devuelve un número antes de un objeto que falla en la siguiente lectura', () => {
  for (const source of ['1 (sin cierre', `1 ${'9'.repeat(400)}`, '1 2 >']) {
    const input = parser(source);
    expect(input.parseObject()).toBe(1);
    expect(input.position).toBe(1);
  }
});

test('conserva la última entrada de cada clave y elimina las de valor nulo', () => {
  expect(parser('<< /A 1 /#41 2 /B null /C 3 /C null /D null /D <<>> >>').parseObject()).toEqual({
    kind: 'dictionary',
    entries: new Map<string, PdfObject>([
      ['A', 2],
      ['D', { kind: 'dictionary', entries: new Map() }],
    ]),
  });
});

test('rechaza claves inválidas, palabras desconocidas y objetos truncados', () => {
  for (const source of ['', '[1', '<< /A', '<< /A 1', '<< /A >>', '<< 1 true >>', 'foo', ']']) {
    expect(() => parser(source).parseObject()).toThrow(PdfError);
  }
  expect(() => parser('<< 1 true >>').parseObject()).toThrow(/byte 3\b/);
});

function nestedObjects(depth: number): string {
  const pairs = Math.floor(depth / 2);
  return '[<< /A '.repeat(pairs) + (depth % 2 === 0 ? 'null' : '[null]') + ' >>]'.repeat(pairs);
}

test('admite 256 niveles combinados de diccionarios y arrays', () => {
  const source = nestedObjects(256);
  const input = parser(source);
  expect(input.parseObject()).toHaveProperty('kind', 'array');
  expect(input.position).toBe(source.length);
});

test('rechaza 257 y 100.000 niveles sin agotar la pila', () => {
  for (const depth of [257, 100_000]) {
    expect(() => parser(nestedObjects(depth)).parseObject()).toThrow(PdfError);
  }
});

test('lee un objeto indirecto hasta endobj y puede continuar con el siguiente', () => {
  const input = parser('7 2 obj 42 endobj\n8 0 obj 7 2 R endobj');
  expect(input.parseIndirectObject()).toEqual({ objectNumber: 7, generation: 2, value: 42 });
  expect(input.parseIndirectObject()).toEqual({
    objectNumber: 8,
    generation: 0,
    value: { kind: 'reference', objectNumber: 7, generation: 2 },
  });
});

test('deja el cursor al inicio de los datos con LF, CRLF o CR', () => {
  for (const ending of ['\n', '\r\n', '\r']) {
    const prefix = `9 0 obj <</Length 10 0 R>> stream${ending}`;
    const input = parser(`${prefix}%\0\xff`);
    expect(input.parseIndirectObject()).toEqual({
      objectNumber: 9,
      generation: 0,
      value: {
        kind: 'stream',
        dictionary: {
          kind: 'dictionary',
          entries: new Map([['Length', { kind: 'reference', objectNumber: 10, generation: 0 }]]),
        },
        dataStart: prefix.length,
      },
    });
    expect(input.position).toBe(prefix.length);
  }
});

test('admite una longitud directa que excede los datos disponibles al leer la cabecera', () => {
  const source = '9 0 obj <</Length 5000>>stream\n';
  expect(parser(source).parseIndirectObject()).toMatchObject({
    value: { kind: 'stream', dataStart: source.length },
  });
});

test('rechaza cabeceras, cierres y separadores inválidos de objetos indirectos', () => {
  for (const source of [
    '',
    '1',
    '1 0',
    '+1 0 obj null endobj',
    '1 -0 obj null endobj',
    '1. 0 obj null endobj',
    '1 0 xref null endobj',
    '1 0 obj',
    '1 0 obj null',
    '1 0 obj null endob',
    '1 0 obj true stream\n',
    '1 0 obj <<>> stream',
    '1 0 obj <<>> stream \n',
    '1 0 obj <<>> stream%\n',
  ]) {
    expect(() => parser(source).parseIndirectObject()).toThrow(PdfError);
  }
});

test('lee los enteros con signo y los de muchas cifras con el valor de Number', () => {
  const values = [
    '-0',
    '+17',
    '007',
    '999999999999999',
    '12345678901234567890',
    '-98765432109876543210',
  ];

  expect(tokens(values.join(' '))).toEqual(
    values.map((value) => ({ kind: 'number', value: Number(value), isInteger: true })),
  );
  expect(lexer('12345678901234567890 ').tryReadUnsignedInteger()).toBe(
    Number('12345678901234567890'),
  );
});
