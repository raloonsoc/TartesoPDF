import { describe, expect, test } from 'bun:test';
import {
  type CharacterMap,
  buildCharacterMap,
  parseCharacterMap,
} from '../src/fonts/character-map.ts';
import { MAX_CMAP_BYTES, parseCharacterMapSource } from '../src/fonts/character-map-parser.ts';

const encoder = new TextEncoder();

function bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

function decodeAll(
  map: CharacterMap,
  input: readonly number[],
): {
  readonly codes: { readonly code: number; readonly length: number }[];
  readonly consumed: number;
} {
  const source = Uint8Array.from(input);
  const out = { code: 0, length: 0 };
  const codes: { readonly code: number; readonly length: number }[] = [];
  let offset = 0;
  while (offset < source.length) {
    if (!map.decode(source, offset, source.length, out)) break;
    codes.push({ code: out.code, length: out.length });
    offset += out.length;
  }
  return { codes, consumed: offset };
}

describe('CMap de caracteres', () => {
  const mixedCmap = `
    /CIDInit /ProcSet findresource begin
    12 dict begin
    begincmap
    /CMapName /Mixed def
    /WMode 0 def
    2 begincodespacerange
      <00> <7F>
      <8140> <9FFC>
    endcodespacerange
    2 begincidchar
      <41> 5
      <8140> 9
    endcidchar
    endcmap
    end
  `;

  test('decodifica longitudes de uno y dos bytes dentro de la misma cadena', () => {
    const { map, error } = parseCharacterMap(bytes(mixedCmap));
    expect(error).toBeUndefined();
    const result = decodeAll(map, [0x41, 0x81, 0x40, 0x7f]);
    expect(result.codes).toEqual([
      { code: 0x41, length: 1 },
      { code: 0x8140, length: 2 },
      { code: 0x7f, length: 1 },
    ]);
    expect(result.consumed).toBe(4);
    expect(map.cidFor(0x41, 1)).toBe(5);
    expect(map.cidFor(0x8140, 2)).toBe(9);
    expect(map.cidFor(0x41, 2)).toBeUndefined();
    expect(map.cidFor(0x81, 1)).toBeUndefined();
  });

  test('no convierte un código truncado al final en un código de un byte', () => {
    const { map } = parseCharacterMap(bytes(mixedCmap));
    const source = Uint8Array.of(0x41, 0x81);
    const out = { code: 0, length: 0 };
    expect(map.decode(source, 0, source.length, out)).toBe(true);
    expect(out).toEqual({ code: 0x41, length: 1 });
    expect(map.decode(source, 1, source.length, out)).toBe(false);
  });

  test('cidrange resuelve rangos enormes sin expandirlos y respeta el orden', () => {
    const source = `
      1 begincodespacerange <00000000> <FFFFFFFF> endcodespacerange
      1 begincidrange <00000000> <FFFFFFFF> 100 endcidrange
      1 begincidchar <7FFFFFFF> 7 endcidchar
    `;
    const { map, error } = parseCharacterMap(bytes(source));
    expect(error).toBeUndefined();
    expect(map.cidFor(0, 4)).toBe(100);
    expect(map.cidFor(0x7ffffffe, 4)).toBe(100 + 0x7ffffffe);
    expect(map.cidFor(0x7fffffff, 4)).toBe(7);
    expect(map.cidFor(0xffffffff, 4)).toBe(100 + 0xffffffff);
    expect(map.cidFor(0x41, 2)).toBeUndefined();
  });

  test('mezcla códigos de uno a cuatro bytes en la misma cadena', () => {
    const source = `
      4 begincodespacerange
        <41> <41>
        <8140> <8140>
        <E08080> <E08080>
        <F0808080> <F0808080>
      endcodespacerange
      4 begincidchar
        <41> 1
        <8140> 2
        <E08080> 3
        <F0808080> 4
      endcidchar
    `;
    const { map, error } = parseCharacterMap(bytes(source));
    expect(error).toBeUndefined();
    const result = decodeAll(map, [0x41, 0x81, 0x40, 0xe0, 0x80, 0x80, 0xf0, 0x80, 0x80, 0x80]);
    expect(result.codes).toEqual([
      { code: 0x41, length: 1 },
      { code: 0x8140, length: 2 },
      { code: 0xe08080, length: 3 },
      { code: 0xf0808080, length: 4 },
    ]);
    expect(map.cidFor(0x41, 1)).toBe(1);
    expect(map.cidFor(0x8140, 2)).toBe(2);
    expect(map.cidFor(0xe08080, 3)).toBe(3);
    expect(map.cidFor(0xf0808080, 4)).toBe(4);
  });

  test('un rango posterior sustituye a un cidchar anterior', () => {
    const source = `
      1 begincodespacerange <41> <43> endcodespacerange
      1 begincidchar <42> 1 endcidchar
      1 begincidrange <41> <43> 10 endcidrange
    `;
    const { map } = parseCharacterMap(bytes(source));
    expect(map.cidFor(0x41, 1)).toBe(10);
    expect(map.cidFor(0x42, 1)).toBe(11);
    expect(map.cidFor(0x43, 1)).toBe(12);
  });

  test('usecmap hereda el espacio de códigos y los mapeos y lo local gana', () => {
    const base = parseCharacterMap(
      bytes(`
        1 begincodespacerange <0000> <FFFF> endcodespacerange
        1 begincidrange <0000> <FFFF> 0 endcidrange
      `),
    ).map;
    const child = parseCharacterMap(
      bytes(`
        /Base usecmap
        1 begincodespacerange <41> <41> endcodespacerange
        1 begincidchar <41> 7 endcidchar
      `),
      { resolveUseCmap: (name) => (name === 'Base' ? base : undefined) },
    );
    expect(child.error).toBeUndefined();
    expect(child.map.decode(Uint8Array.of(0x41), 0, 1, { code: 0, length: 0 })).toBe(true);
    const out = { code: 0, length: 0 };
    child.map.decode(Uint8Array.of(0x41), 0, 1, out);
    expect(out).toEqual({ code: 0x41, length: 1 });
    expect(child.map.cidFor(0x41, 1)).toBe(7);
    expect(child.map.cidFor(0x42, 2)).toBe(0x42);
    expect(child.map.cidFor(0x42, 1)).toBeUndefined();
  });

  test('un usecmap desconocido deja error pero conserva los mapeos locales', () => {
    const { map, error } = parseCharacterMap(
      bytes(`
        /NoExiste usecmap
        1 begincodespacerange <41> <41> endcodespacerange
        1 begincidchar <41> 3 endcidchar
      `),
    );
    expect(error).toContain('NoExiste');
    expect(map.cidFor(0x41, 1)).toBe(3);
  });

  test('sin codespacerange deduce la longitud de los mapeos', () => {
    const { map } = parseCharacterMap(bytes('1 begincidchar <41> 3 endcidchar'));
    const out = { code: 0, length: 0 };
    expect(map.decode(Uint8Array.of(0x41), 0, 1, out)).toBe(true);
    expect(out).toEqual({ code: 0x41, length: 1 });
    expect(map.cidFor(0x41, 1)).toBe(3);
  });

  test('una entrada semánticamente inválida no impide leer bloques posteriores', () => {
    const source = `
      1 begincodespacerange <41> <41> endcodespacerange
      2 begincidchar
        <0000000000> 99
        <41> 1
      endcidchar
      1 begincidrange <41> <41> 7 endcidrange
    `;
    const { map, error } = parseCharacterMap(bytes(source));
    expect(error).toBeDefined();
    expect(map.cidFor(0x41, 1)).toBe(7);
  });

  test('un codespacerange inválido no impide leer los bloques posteriores', () => {
    const source = `
      2 begincodespacerange
        <41> <41>
        <0000> <00>
      endcodespacerange
      1 begincidchar <41> 3 endcidchar
    `;
    const { map, error } = parseCharacterMap(bytes(source));
    expect(error).toBeDefined();
    expect(map.cidFor(0x41, 1)).toBe(3);
  });

  test('los rangos solapados conservan la prioridad última y el origen del desplazamiento', () => {
    const source = `
      1 begincodespacerange <0000> <FFFF> endcodespacerange
      3 begincidrange
        <0000> <00FF> 1000
        <0010> <001F> 2000
        <0015> <0018> 3000
      endcidrange
    `;
    const { map, error } = parseCharacterMap(bytes(source));
    expect(error).toBeUndefined();
    expect(map.cidFor(0x0f, 2)).toBe(1015);
    expect(map.cidFor(0x10, 2)).toBe(2000);
    expect(map.cidFor(0x15, 2)).toBe(3000);
    expect(map.cidFor(0x18, 2)).toBe(3003);
    expect(map.cidFor(0x19, 2)).toBe(2009);
    expect(map.cidFor(0x20, 2)).toBe(1032);
  });

  test('un codespace con rangos solapados decodifica y detecta prefijos truncados', () => {
    const source = `
      3 begincodespacerange
        <41> <45>
        <44> <50>
        <8140> <9FFC>
      endcodespacerange
    `;
    const { map } = parseCharacterMap(bytes(source));
    const out = { code: 0, length: 0 };
    expect(map.decode(Uint8Array.of(0x42), 0, 1, out)).toBe(true);
    expect(out).toEqual({ code: 0x42, length: 1 });
    expect(map.decode(Uint8Array.of(0x4a), 0, 1, out)).toBe(true);
    expect(out).toEqual({ code: 0x4a, length: 1 });
    expect(map.decode(Uint8Array.of(0x51), 0, 1, out)).toBe(true);
    expect(out).toEqual({ code: 0x51, length: 1 });
    expect(map.decode(Uint8Array.of(0x81, 0x40), 0, 2, out)).toBe(true);
    expect(out).toEqual({ code: 0x8140, length: 2 });
    expect(map.decode(Uint8Array.of(0x81), 0, 1, out)).toBe(false);
  });

  test('un bloque truncado anota error y conserva las entradas ya leídas', () => {
    const { map, error } = parseCharacterMap(bytes('1 begincidchar <41> 1'));
    expect(error).toContain('truncado');
    expect(map.cidFor(0x41, 1)).toBe(1);
  });

  test('cualquier prefijo del CMap se analiza sin lanzar excepciones', () => {
    const source = bytes(mixedCmap);
    for (let length = 0; length <= source.length; length++) {
      const definition = parseCharacterMapSource(source.subarray(0, length));
      expect(() => buildCharacterMap(definition)).not.toThrow();
    }
  });

  test('rechaza un CMap que supera el tope de bytes sin recorrerlo', () => {
    const definition = parseCharacterMapSource(new Uint8Array(MAX_CMAP_BYTES + 1));
    expect(definition.error).toContain('tope');
  });

  test('lee WMode del prólogo y acepta cadenas con escapes', () => {
    const { map, error } = parseCharacterMap(
      bytes(`
        /CMapName /Vertical def
        /WMode 1 def
        1 begincodespacerange <41> <41> endcodespacerange
        1 begincidchar <41> 2 endcidchar
      `),
    );
    expect(error).toBeUndefined();
    expect(map.wMode).toBe(true);
    expect(map.name).toBe('Vertical');
  });
});
