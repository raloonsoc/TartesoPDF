import { describe, expect, test } from 'bun:test';
import {
  MAX_TO_UNICODE_ARRAY_ITEMS,
  MAX_TO_UNICODE_BYTES,
  parseToUnicodeMap,
} from '../src/fonts/to-unicode-map.ts';

const encoder = new TextEncoder();

function bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

const SAMPLE = `
/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
1 begincodespacerange
<00> <FF>
endcodespacerange
4 beginbfchar
<41> <0041>
<0041> <0058>
<42> <00660069>
<43> <D83DDE00>
endbfchar
3 beginbfrange
<44> <46> <0061>
<47> <48> [<00670068> <D83DDE01>]
<50> <52> <00610062>
endbfrange
2 beginbfchar
<000001> <0059>
<00000001> <005A>
endbfchar
endcmap
`;

describe('CMap /ToUnicode', () => {
  test('distingue la longitud del código fuente y decodifica UTF-16BE múltiple', () => {
    const { map, error } = parseToUnicodeMap(bytes(SAMPLE));
    expect(error).toBeUndefined();
    expect(map.lookup(0x41, 1)).toBe('A');
    expect(map.lookup(0x41, 2)).toBe('X');
    expect(map.lookup(0x42, 1)).toBe('fi');
    expect(map.lookup(0x43, 1)).toBe('😀');
    expect(map.lookup(0x44, 1)).toBe('a');
    expect(map.lookup(0x45, 1)).toBe('b');
    expect(map.lookup(0x46, 1)).toBe('c');
    expect(map.lookup(0x47, 1)).toBe('gh');
    expect(map.lookup(0x48, 1)).toBe('😁');
    expect(map.lookup(0x50, 1)).toBe('ab');
    expect(map.lookup(0x51, 1)).toBe('ac');
    expect(map.lookup(0x52, 1)).toBe('ad');
    expect(map.lookup(1, 3)).toBe('Y');
    expect(map.lookup(1, 4)).toBe('Z');
    expect(map.lookup(0x41, 3)).toBeUndefined();
    expect(map.lookup(0x49, 1)).toBeUndefined();
  });

  test('bfrange con rango enorme se resuelve sin expandirlo', () => {
    const { map, error } = parseToUnicodeMap(
      bytes('1 beginbfrange <00000000> <FFFFFFFF> <0041> endbfrange'),
    );
    expect(error).toBeUndefined();
    expect(map.lookup(0, 4)).toBe('A');
    expect(map.lookup(1, 4)).toBe('B');
    expect(map.lookup(0x7fffffff, 4)).toBe(String.fromCharCode((0x41 + 0x7fffffff) % 0x10000));
    expect(map.lookup(0xffffffff, 4)).toBe(String.fromCharCode((0x41 + 0xffffffff) % 0x10000));
  });

  test('bfchar con destinos inválidos se omiten y los destinos múltiples se conservan', () => {
    const { map, error } = parseToUnicodeMap(
      bytes(`
        3 beginbfchar
        <41> <00410042>
        <42> <00410>
        <43> <D83DDE80>
        endbfchar
      `),
    );
    expect(error).toBeDefined();
    expect(map.lookup(0x41, 1)).toBe('AB');
    expect(map.lookup(0x42, 1)).toBeUndefined();
    expect(map.lookup(0x43, 1)).toBe('🚀');
  });

  test('una entrada semánticamente inválida no impide leer bloques posteriores', () => {
    const firstOnly = parseToUnicodeMap(bytes('1 beginbfchar <41> <00410> endbfchar'));
    const result = parseToUnicodeMap(
      bytes(`
        2 beginbfchar
          <41> <00410>
          <42> <0042>
        endbfchar
        1 beginbfrange <00> <0001> <0041> endbfrange
        1 beginbfrange <43> <43> <0063> endbfrange
        2 beginbfrange
          <44> <44> <0064>
          <45> <45> <0065>
        endbfrange
      `),
    );
    expect(result.error).toBe(firstOnly.error);
    expect(result.map.lookup(0x42, 1)).toBe('B');
    expect(result.map.lookup(0x43, 1)).toBe('c');
    expect(result.map.lookup(0x44, 1)).toBe('d');
    expect(result.map.lookup(0x45, 1)).toBe('e');
  });

  test('los rangos bfrange solapados conservan prioridad y offset respecto a su inicio', () => {
    const { map, error } = parseToUnicodeMap(
      bytes(`
        1 beginbfrange <40> <50> <0061> endbfrange
        1 beginbfrange <44> <46> <0041> endbfrange
        1 beginbfchar <45> <005A> endbfchar
      `),
    );
    expect(error).toBeUndefined();
    expect(map.lookup(0x43, 1)).toBe('d');
    expect(map.lookup(0x44, 1)).toBe('A');
    expect(map.lookup(0x45, 1)).toBe('Z');
    expect(map.lookup(0x46, 1)).toBe('C');
    expect(map.lookup(0x47, 1)).toBe('h');
    expect(map.lookup(0x50, 1)).toBe('q');
  });

  test('un array demasiado grande de bfrange se corta con error', () => {
    const items = Array.from({ length: MAX_TO_UNICODE_ARRAY_ITEMS + 1 }, () => '<0041>').join(' ');
    const { map, error } = parseToUnicodeMap(
      bytes(`1 beginbfrange <00> <FF> [${items}] endbfrange`),
    );
    expect(error).toContain(String(MAX_TO_UNICODE_ARRAY_ITEMS));
    expect(map.lookup(0, 1)).toBeUndefined();
  });

  test('un bfchar truncado anota error y conserva las entradas previas', () => {
    const { map, error } = parseToUnicodeMap(bytes('1 beginbfchar <41> <0041> <42> <0042>'));
    expect(error).toContain('truncado');
    expect(map.lookup(0x41, 1)).toBe('A');
    expect(map.lookup(0x42, 1)).toBe('B');
  });

  test('cualquier prefijo se analiza sin lanzar y un ToUnicode enorme se rechaza', () => {
    const source = bytes(SAMPLE);
    for (let length = 0; length <= source.length; length++) {
      const result = parseToUnicodeMap(source.subarray(0, length));
      expect(() => result.map.lookup(0x41, 1)).not.toThrow();
    }
    const oversized = parseToUnicodeMap(new Uint8Array(MAX_TO_UNICODE_BYTES + 1));
    expect(oversized.error).toContain('tope');
    expect(oversized.map.lookup(0x41, 1)).toBeUndefined();
  });

  test('un rango bfrange con longitudes distintas se rechaza', () => {
    const { map, error } = parseToUnicodeMap(bytes('1 beginbfrange <00> <0001> <0041> endbfrange'));
    expect(error).toBeDefined();
    expect(map.lookup(0, 1)).toBeUndefined();
  });
});
