import {
  adaptivePixels,
  atBytes,
  genericData,
  type GenericOptions,
  type Rows,
} from './jbig2-fixtures.ts';

export const SYMBOL_DICTIONARY = 0;
export const INTERMEDIATE_TEXT = 4;
export const TEXT = 6;
export const PATTERN_DICTIONARY = 16;
export const HALFTONE = 22;
export const INTERMEDIATE_GENERIC = 36;
export const GENERIC = 38;
export const INTERMEDIATE_REFINEMENT = 40;
export const REFINEMENT = 42;
export const PAGE = 48;
export const END_OF_PAGE = 49;
export const END_OF_STRIPE = 50;
export const TABLES = 53;

export const OR = 0;
export const AND = 1;
export const XOR = 2;
export const XNOR = 3;
export const REPLACE = 4;

export function u32(value: number): number[] {
  return [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

export function u16(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff];
}

export type Segment = {
  readonly number: number;
  readonly type: number;
  readonly data: ArrayLike<number>;
  readonly references?: readonly number[];
  readonly length?: number;
};

export function segments(...list: readonly Segment[]): Uint8Array {
  const bytes: number[] = [];
  for (const { number, type, data, references = [], length } of list) {
    bytes.push(...u32(number), type, references.length << 5, ...references, 1);
    bytes.push(...u32(length ?? data.length), ...Array.from(data));
  }
  return Uint8Array.from(bytes);
}

export function pageSegment(width: number, height: number, flags = 0, striping = 0): Segment {
  const data = [...u32(width), ...u32(height), ...u32(0), ...u32(0), flags, ...u16(striping)];
  return { number: 0, type: PAGE, data };
}

export function regionInfo(rows: Rows, x = 0, y = 0, operator = OR): number[] {
  return [...u32(rows[0]?.length ?? 0), ...u32(rows.length), ...u32(x), ...u32(y), operator];
}

export function generic(
  rows: Rows,
  options: GenericOptions,
  x = 0,
  y = 0,
  operator = OR,
): number[] {
  const flags =
    (options.template << 1) |
    (options.typical === true ? 8 : 0) |
    (options.extended === true ? 16 : 0);
  return [
    ...regionInfo(rows, x, y, operator),
    flags,
    ...atBytes(adaptivePixels(options)),
    ...genericData(rows, options),
  ];
}
