import { FontError } from './font-error.ts';
import { GLYPH_NAME_DATA } from './glyph-name-data.ts';

const NULL_GLYPH_NAME = '.null';
const NULL_CHARACTER = '\u0000';
const PERIOD = '.';
const UNDERSCORE = '_';
const ASSIGNMENT = '=';
const UNI_PREFIX = 'uni';
const U_PREFIX = 'u';
const UNI_GROUP_DIGITS = 4;
const U_MIN_DIGITS = 4;
const U_MAX_DIGITS = 6;
const HEX_RADIX = 16;
const SURROGATE_START = 0xd800;
const SURROGATE_END = 0xdfff;
const MAX_UNICODE = 0x10ffff;
const DIGIT_ZERO = 0x30;
const DIGIT_NINE = 0x39;
const UPPER_A = 0x41;
const UPPER_F = 0x46;

let glyphNames: ReadonlyMap<string, string> | undefined;

function loadGlyphNames(): ReadonlyMap<string, string> {
  if (glyphNames !== undefined) return glyphNames;
  const table = new Map<string, string>();
  for (const entry of GLYPH_NAME_DATA.trim().split(/\s+/)) {
    const separator = entry.indexOf(ASSIGNMENT);
    if (separator <= 0) continue;
    const name = entry.slice(0, separator);
    const value = Number.parseInt(entry.slice(separator + 1), HEX_RADIX);
    if (Number.isNaN(value)) {
      throw new FontError(`Entrada mal formada en la tabla de nombres de glifo: ${entry}`);
    }
    table.set(name, String.fromCodePoint(value));
  }
  glyphNames = table;
  return table;
}

function isUpperHex(text: string): boolean {
  if (text.length === 0) return false;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    const isDigit = code >= DIGIT_ZERO && code <= DIGIT_NINE;
    const isLetter = code >= UPPER_A && code <= UPPER_F;
    if (!isDigit && !isLetter) return false;
  }
  return true;
}

function isSurrogate(value: number): boolean {
  return value >= SURROGATE_START && value <= SURROGATE_END;
}

function parseUniName(component: string): string | undefined {
  const digits = component.slice(UNI_PREFIX.length);
  if (digits.length === 0 || digits.length % UNI_GROUP_DIGITS !== 0) return undefined;
  let result = '';
  for (let index = 0; index < digits.length; index += UNI_GROUP_DIGITS) {
    const group = digits.slice(index, index + UNI_GROUP_DIGITS);
    if (!isUpperHex(group)) return undefined;
    const value = Number.parseInt(group, HEX_RADIX);
    if (isSurrogate(value)) return undefined;
    result += String.fromCodePoint(value);
  }
  return result;
}

function parseUName(component: string): string | undefined {
  const digits = component.slice(U_PREFIX.length);
  if (digits.length < U_MIN_DIGITS || digits.length > U_MAX_DIGITS || !isUpperHex(digits)) {
    return undefined;
  }
  const value = Number.parseInt(digits, HEX_RADIX);
  if (value > MAX_UNICODE || isSurrogate(value)) return undefined;
  return String.fromCodePoint(value);
}

function unicodeForComponent(component: string): string | undefined {
  if (component.length === 0) return undefined;
  const named = loadGlyphNames().get(component);
  if (named !== undefined) return named;
  if (component.startsWith(UNI_PREFIX)) return parseUniName(component);
  if (component.startsWith(U_PREFIX)) return parseUName(component);
  return undefined;
}

export function unicodeForGlyphName(name: string): string | undefined {
  if (name === NULL_GLYPH_NAME) return NULL_CHARACTER;
  const period = name.indexOf(PERIOD);
  const base = period === -1 ? name : name.slice(0, period);
  if (base.length === 0) return undefined;
  let result = '';
  let start = 0;
  while (start <= base.length) {
    const underscore = base.indexOf(UNDERSCORE, start);
    const end = underscore === -1 ? base.length : underscore;
    const component = base.slice(start, end);
    const mapped = unicodeForComponent(component);
    if (mapped === undefined) return undefined;
    result += mapped;
    if (underscore === -1) break;
    start = underscore + 1;
  }
  return result;
}
