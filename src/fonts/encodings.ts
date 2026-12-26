import {
  MAC_ROMAN_ENCODING_DATA,
  STANDARD_ENCODING_DATA,
  WIN_ANSI_ENCODING_DATA,
} from './encoding-data.ts';

export type EncodingName = 'StandardEncoding' | 'WinAnsiEncoding' | 'MacRomanEncoding';

const ENCODING_SIZE = 256;
const EMPTY_TOKEN = '-';

const ENCODING_DATA: Readonly<Record<EncodingName, string>> = {
  StandardEncoding: STANDARD_ENCODING_DATA,
  WinAnsiEncoding: WIN_ANSI_ENCODING_DATA,
  MacRomanEncoding: MAC_ROMAN_ENCODING_DATA,
};

const cache = new Map<EncodingName, readonly (string | undefined)[]>();

function buildEncoding(name: EncodingName): readonly (string | undefined)[] {
  const tokens = ENCODING_DATA[name].trim().split(/\s+/);
  if (tokens.length !== ENCODING_SIZE) {
    throw new Error(`La tabla de codificación ${name} no tiene ${ENCODING_SIZE} entradas`);
  }
  const encoding: (string | undefined)[] = [];
  for (const token of tokens) {
    encoding.push(token === EMPTY_TOKEN ? undefined : token);
  }
  return encoding;
}

export function baseEncoding(name: EncodingName): readonly (string | undefined)[] {
  const cached = cache.get(name);
  if (cached !== undefined) return cached;
  const encoding = buildEncoding(name);
  cache.set(name, encoding);
  return encoding;
}
