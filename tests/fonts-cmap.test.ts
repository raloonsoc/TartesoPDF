import { describe, expect, test } from 'bun:test';
import { parseTrueType, type CmapTable, type TrueTypeFont } from '../src/fonts/truetype.ts';
import { buildTrueTypeFont, type TestCmap } from './truetype-builder.ts';

function fontWithCmaps(cmaps: readonly TestCmap[], glyphCount = 32): TrueTypeFont {
  const glyphs = Array.from({ length: glyphCount }, () => ({ kind: 'empty' as const }));
  return parseTrueType(buildTrueTypeFont({ glyphs, cmaps }));
}

function cmapFor(font: TrueTypeFont, platform: number, encoding: number): CmapTable {
  const found = font.cmaps.find((cmap) => cmap.platform === platform && cmap.encoding === encoding);
  if (found === undefined) {
    throw new Error(`No se encontró el cmap (${platform}, ${encoding})`);
  }
  return found;
}

function rawSubtable(format: number, length = 16): Uint8Array {
  const bytes = new Uint8Array(length);
  new DataView(bytes.buffer).setUint16(0, format, false);
  return bytes;
}

describe('Tabla cmap', () => {
  test('el formato 0 busca directamente en los 256 códigos', () => {
    const font = fontWithCmaps([
      {
        platform: 3,
        encoding: 1,
        format: 0,
        mappings: [
          [0x41, 3],
          [0xff, 7],
        ],
      },
    ]);
    const cmap = cmapFor(font, 3, 1);
    expect(cmap.glyphFor(0x41)).toBe(3);
    expect(cmap.glyphFor(0xff)).toBe(7);
    expect(cmap.glyphFor(0)).toBe(0);
    expect(cmap.glyphFor(0x100)).toBe(0);
    expect(cmap.glyphFor(-1)).toBe(0);
    expect(cmap.glyphFor(1.5)).toBe(0);
    expect(cmap.glyphFor(Number.NaN)).toBe(0);
  });

  test('el formato 0 ignora un glifo fuera del recuento de la fuente', () => {
    const font = fontWithCmaps(
      [{ platform: 3, encoding: 1, format: 0, mappings: [[0x41, 40]] }],
      32,
    );
    expect(cmapFor(font, 3, 1).glyphFor(0x41)).toBe(0);
  });

  test('el formato 4 con idDelta resuelve segmentos y huecos', () => {
    const font = fontWithCmaps([
      {
        platform: 3,
        encoding: 1,
        format: 4,
        mappings: [
          [0x41, 10],
          [0x42, 11],
          [0x43, 12],
          [0x100, 20],
        ],
      },
    ]);
    const cmap = cmapFor(font, 3, 1);
    expect(cmap.glyphFor(0x41)).toBe(10);
    expect(cmap.glyphFor(0x42)).toBe(11);
    expect(cmap.glyphFor(0x43)).toBe(12);
    expect(cmap.glyphFor(0x100)).toBe(20);
    expect(cmap.glyphFor(0x40)).toBe(0);
    expect(cmap.glyphFor(0x44)).toBe(0);
    expect(cmap.glyphFor(0xff)).toBe(0);
    expect(cmap.glyphFor(0xffff)).toBe(0);
    expect(cmap.glyphFor(0x10000)).toBe(0);
  });

  test('el formato 4 ignora un length que miente', () => {
    const font = fontWithCmaps([
      {
        platform: 3,
        encoding: 1,
        format: 4,
        mappings: [
          [0x41, 10],
          [0x42, 11],
        ],
        lengthOverride: 4,
      },
    ]);
    expect(cmapFor(font, 3, 1).glyphFor(0x41)).toBe(10);
    expect(cmapFor(font, 3, 1).glyphFor(0x42)).toBe(11);
  });

  test('el formato 4 con idRangeOffset lee glyphIdArray', () => {
    const font = fontWithCmaps([
      {
        platform: 3,
        encoding: 1,
        format: 4,
        mode: 'rangeOffset',
        mappings: [
          [0x41, 10],
          [0x42, 20],
          [0x300, 27],
          [0x301, 28],
          [0x302, 29],
        ],
        lengthOverride: 8,
      },
    ]);
    const cmap = cmapFor(font, 3, 1);
    expect(cmap.glyphFor(0x41)).toBe(10);
    expect(cmap.glyphFor(0x42)).toBe(20);
    expect(cmap.glyphFor(0x300)).toBe(27);
    expect(cmap.glyphFor(0x301)).toBe(28);
    expect(cmap.glyphFor(0x302)).toBe(29);
    expect(cmap.glyphFor(0x40)).toBe(0);
    expect(cmap.glyphFor(0x43)).toBe(0);
    expect(cmap.glyphFor(0x2ff)).toBe(0);
    expect(cmap.glyphFor(0x303)).toBe(0);
    expect(cmap.glyphFor(0xffff)).toBe(0);
  });

  test('el formato 4 respeta el segmento final 0xFFFF y los códigos altos', () => {
    const font = fontWithCmaps([
      {
        platform: 3,
        encoding: 1,
        format: 4,
        mappings: [[0xfffe, 5]],
      },
    ]);
    const cmap = cmapFor(font, 3, 1);
    expect(cmap.glyphFor(0xfffe)).toBe(5);
    expect(cmap.glyphFor(0xffff)).toBe(0);
  });

  test('el formato 6 usa firstCode y entryCount', () => {
    const font = fontWithCmaps([
      {
        platform: 3,
        encoding: 1,
        format: 6,
        mappings: [
          [0x41, 10],
          [0x42, 12],
          [0x44, 14],
        ],
        lengthOverride: 0,
      },
    ]);
    const cmap = cmapFor(font, 3, 1);
    expect(cmap.glyphFor(0x41)).toBe(10);
    expect(cmap.glyphFor(0x42)).toBe(12);
    expect(cmap.glyphFor(0x43)).toBe(0);
    expect(cmap.glyphFor(0x44)).toBe(14);
    expect(cmap.glyphFor(0x40)).toBe(0);
    expect(cmap.glyphFor(0x45)).toBe(0);
    expect(cmap.glyphFor(0xe41)).toBe(0);
  });

  test('el formato 12 resuelve grupos, BMP y fuera del BMP', () => {
    const font = fontWithCmaps([
      {
        platform: 3,
        encoding: 1,
        format: 12,
        mappings: [
          [0x41, 10],
          [0x42, 11],
          [0x44, 20],
          [0x1f600, 30],
        ],
      },
    ]);
    const cmap = cmapFor(font, 3, 1);
    expect(cmap.glyphFor(0x41)).toBe(10);
    expect(cmap.glyphFor(0x42)).toBe(11);
    expect(cmap.glyphFor(0x43)).toBe(0);
    expect(cmap.glyphFor(0x44)).toBe(20);
    expect(cmap.glyphFor(0x1f600)).toBe(30);
    expect(cmap.glyphFor(0x1f601)).toBe(0);
    expect(cmap.glyphFor(0xffffffff)).toBe(0);
    expect(cmap.glyphFor(-1)).toBe(0);
    expect(cmap.glyphFor(Number.NaN)).toBe(0);
  });

  test('el formato 12 no reserva memoria por millones de grupos declarados', () => {
    const font = fontWithCmaps([
      {
        platform: 3,
        encoding: 1,
        format: 12,
        mappings: [[0x41, 10]],
        numGroupsOverride: 5_000_000,
      },
    ]);
    const cmap = cmapFor(font, 3, 1);
    expect(cmap.glyphFor(0x41)).toBe(10);
    expect(cmap.glyphFor(0x42)).toBe(0);
    const empty = fontWithCmaps([
      {
        platform: 3,
        encoding: 1,
        format: 12,
        mappings: [],
        numGroupsOverride: 0xffffffff,
      },
    ]);
    expect(cmapFor(empty, 3, 1).glyphFor(0x41)).toBe(0);
  });

  test('el formato 12 ignora glifos fuera del recuento de la fuente', () => {
    const font = fontWithCmaps(
      [{ platform: 3, encoding: 1, format: 12, mappings: [[0x41, 50]] }],
      32,
    );
    expect(cmapFor(font, 3, 1).glyphFor(0x41)).toBe(0);
  });

  test('ignora sin fallar los formatos 2, 10, 13 y 14', () => {
    const font = fontWithCmaps([
      { platform: 3, encoding: 10, raw: rawSubtable(10) },
      { platform: 3, encoding: 13, raw: rawSubtable(13) },
      { platform: 0, encoding: 5, raw: rawSubtable(14) },
      { platform: 3, encoding: 1, raw: rawSubtable(2) },
      { platform: 1, encoding: 0, format: 0, mappings: [[0x41, 4]] },
    ]);
    expect(font.cmaps).toHaveLength(1);
    expect(font.cmaps[0]?.platform).toBe(1);
    expect(cmapFor(font, 1, 0).glyphFor(0x41)).toBe(4);
  });

  test('una subtabla rota cuesta solo esa subtabla', () => {
    const brokenFormat4 = rawSubtable(4, 14);
    brokenFormat4[7] = 0;
    const font = fontWithCmaps([
      { platform: 3, encoding: 1, raw: brokenFormat4 },
      { platform: 3, encoding: 1, raw: Uint8Array.of(0, 4) },
      { platform: 1, encoding: 0, format: 6, mappings: [[0x41, 6]] },
    ]);
    expect(font.cmaps).toHaveLength(1);
    expect(cmapFor(font, 1, 0).glyphFor(0x41)).toBe(6);
  });

  test('una tabla cmap con el directorio truncado no rompe la fuente', () => {
    const font = fontWithCmaps([], 4);
    expect(font.cmaps).toEqual([]);
    const bytes = buildTrueTypeFont({
      glyphs: [{ kind: 'empty' }],
      tableOverrides: { cmap: Uint8Array.of(0, 0, 0, 5) },
    });
    expect(parseTrueType(bytes).cmaps).toEqual([]);
  });

  test('varias subtablas del mismo par plataforma-codificación conservan el orden', () => {
    const font = fontWithCmaps([
      { platform: 3, encoding: 1, format: 0, mappings: [[0x41, 1]] },
      { platform: 3, encoding: 1, format: 0, mappings: [[0x41, 2]] },
    ]);
    expect(font.cmaps).toHaveLength(2);
    expect(font.cmaps.map((cmap) => cmap.glyphFor(0x41))).toEqual([1, 2]);
  });
});

function rawFormat4(
  segments: readonly (readonly [start: number, end: number, delta: number, rangeOffset: number])[],
): Uint8Array {
  const bytes = new Uint8Array(16 + segments.length * 8);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 4);
  view.setUint16(2, bytes.length);
  view.setUint16(6, segments.length * 2);
  for (const [index, [start, end, delta, rangeOffset]] of segments.entries()) {
    view.setUint16(14 + index * 2, end);
    view.setUint16(16 + (segments.length + index) * 2, start);
    view.setUint16(16 + (segments.length * 2 + index) * 2, delta & 0xffff);
    view.setUint16(16 + (segments.length * 3 + index) * 2, rangeOffset);
  }
  return bytes;
}

test('un segmento final del formato 4 que apunta fuera no invalida los demás', () => {
  const raw = rawFormat4([
    [0x41, 0x43, 10 - 0x41, 0],
    [0xffff, 0xffff, 1, 0xffff],
  ]);
  const cmap = cmapFor(fontWithCmaps([{ platform: 3, encoding: 1, raw }]), 3, 1);
  expect(cmap.glyphFor(0x42)).toBe(11);
  expect(cmap.glyphFor(0xffff)).toBe(0);
});

test('el formato 4 encuentra los códigos aunque los segmentos estén desordenados', () => {
  const raw = rawFormat4([
    [0x61, 0x63, 20 - 0x61, 0],
    [0x41, 0x43, 10 - 0x41, 0],
    [0xffff, 0xffff, 1, 0],
  ]);
  const cmap = cmapFor(fontWithCmaps([{ platform: 3, encoding: 1, raw }]), 3, 1);
  expect(cmap.glyphFor(0x41)).toBe(10);
  expect(cmap.glyphFor(0x63)).toBe(22);
});
