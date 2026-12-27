import { describe, expect, test } from 'bun:test';
import { FontError } from '../src/fonts/font-error.ts';
import { parseVerticalSubstitutions } from '../src/fonts/gsub-vertical.ts';

function words(...values: readonly number[]): number[] {
  return values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
}

function tag(text: string): number[] {
  return [...text].map((character) => character.charCodeAt(0));
}

function gsub(featureTag: string, lookupType: number, subtables: readonly number[][]): Uint8Array {
  const featureList = [...words(1), ...tag(featureTag), ...words(8, 0, 1, 0)];
  const offsets: number[] = [];
  let offset = 6 + subtables.length * 2;
  for (const subtable of subtables) {
    offsets.push(offset);
    offset += subtable.length;
  }
  const lookup = [...words(lookupType, 0, subtables.length, ...offsets), ...subtables.flat()];
  const lookupList = [...words(1, 4), ...lookup];
  const header = words(1, 0, 0, 10, 10 + featureList.length);
  return Uint8Array.from([...header, ...featureList, ...lookupList]);
}

const DELTA = words(1, 6, 100, 1, 2, 5, 9);
const LIST = words(2, 10, 2, 70, 80, 2, 1, 20, 21, 0);

describe('Sustituciones verticales de GSUB', () => {
  test('aplica la sustitución por delta y por lista de la característica vert', () => {
    const substitute = parseVerticalSubstitutions(gsub('vert', 1, [DELTA, LIST]));
    expect([5, 9, 20, 21, 6].map(substitute)).toEqual([105, 109, 70, 80, 6]);
  });

  test('ignora otras características y otros tipos de lookup', () => {
    expect(parseVerticalSubstitutions(gsub('liga', 1, [DELTA]))(5)).toBe(5);
    expect(parseVerticalSubstitutions(gsub('vert', 4, [DELTA]))(5)).toBe(5);
  });

  test('una tabla truncada o que miente en sus recuentos falla con FontError', () => {
    const table = gsub('vert', 1, [LIST]);
    expect(() => parseVerticalSubstitutions(table.subarray(0, table.length - 4))).toThrow(
      FontError,
    );
    const huge = gsub('vert', 1, [words(1, 6, 1, 2, 1, 0, 0xffff, 0)]);
    const many = gsub('vert', 1, [words(1, 6, 1, 2, 2, 0, 0xffff, 0, 0, 0xffff, 0)]);
    expect(parseVerticalSubstitutions(huge)(7)).toBe(8);
    expect(() => parseVerticalSubstitutions(many)).toThrow(FontError);
  });
});
