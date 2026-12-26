import { FontError } from './font-error.ts';
import {
  SYMBOL_ENCODING_DATA,
  SYMBOL_NAME_UNICODE_DATA,
  SYMBOL_WIDTHS,
  ZAPF_DINGBATS_ENCODING_DATA,
  ZAPF_DINGBATS_NAME_UNICODE_DATA,
  ZAPF_DINGBATS_WIDTHS,
} from './standard-encoding-data.ts';

export type StandardBuiltInEncoding = 'Symbol' | 'ZapfDingbats';

const CODE_COUNT = 256;
const EMPTY_TOKEN = '-';
const MAP_SEPARATOR = '=';
const HEX_RADIX = 16;

type BuiltInTable = {
  readonly names: readonly (string | undefined)[];
  readonly unicodeByName: ReadonlyMap<string, string>;
  readonly unicodeByCode: readonly (string | undefined)[];
};

let tables: Readonly<Record<StandardBuiltInEncoding, BuiltInTable>> | undefined;

function parseNames(data: string): readonly (string | undefined)[] {
  const tokens = data.trim().split(/\s+/);
  if (tokens.length !== CODE_COUNT) {
    throw new FontError(
      `La codificación integrada dice tener ${tokens.length} entradas en vez de ${CODE_COUNT}`,
    );
  }
  return tokens.map((token) => (token === EMPTY_TOKEN ? undefined : token));
}

function parseUnicodeByName(data: string): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const token of data.trim().split(/\s+/)) {
    const separator = token.indexOf(MAP_SEPARATOR);
    if (separator <= 0) {
      throw new FontError(`Entrada mal formada en la tabla Unicode: ${token}`);
    }
    const name = token.slice(0, separator);
    const value = Number.parseInt(token.slice(separator + 1), HEX_RADIX);
    if (!Number.isSafeInteger(value) || value < 0 || value > 0x10ffff) {
      throw new FontError(`Valor Unicode inválido para el nombre ${name}`);
    }
    map.set(name, String.fromCodePoint(value));
  }
  return map;
}

function buildTable(namesData: string, unicodeData: string): BuiltInTable {
  const names = parseNames(namesData);
  const unicodeByName = parseUnicodeByName(unicodeData);
  const unicodeByCode: (string | undefined)[] = [];
  for (const name of names) {
    unicodeByCode.push(name === undefined ? undefined : unicodeByName.get(name));
  }
  return { names, unicodeByName, unicodeByCode };
}

function loadTables(): Readonly<Record<StandardBuiltInEncoding, BuiltInTable>> {
  if (tables !== undefined) return tables;
  tables = {
    Symbol: buildTable(SYMBOL_ENCODING_DATA, SYMBOL_NAME_UNICODE_DATA),
    ZapfDingbats: buildTable(ZAPF_DINGBATS_ENCODING_DATA, ZAPF_DINGBATS_NAME_UNICODE_DATA),
  };
  return tables;
}

function validCode(code: number): boolean {
  return Number.isInteger(code) && code >= 0 && code < CODE_COUNT;
}

export function builtInEncodingName(
  kind: StandardBuiltInEncoding,
  code: number,
): string | undefined {
  if (!validCode(code)) return undefined;
  return loadTables()[kind].names[code];
}

export function builtInWidth(
  kind: StandardBuiltInEncoding,
  code: number,
  name: string | undefined,
): number | undefined {
  const index = name ? loadTables()[kind].names.indexOf(name) : code;
  const width = (kind === 'Symbol' ? SYMBOL_WIDTHS : ZAPF_DINGBATS_WIDTHS)[index];
  return width === 0 ? undefined : width;
}

export function builtInEncodingUnicode(
  kind: StandardBuiltInEncoding,
  code: number,
): string | undefined {
  if (!validCode(code)) return undefined;
  return loadTables()[kind].unicodeByCode[code];
}

export function builtInEncodingUnicodeForName(
  kind: StandardBuiltInEncoding,
  name: string,
): string | undefined {
  if (name.length === 0) return undefined;
  return loadTables()[kind].unicodeByName.get(name);
}

export function symbolOrDingbatUnicodeForName(name: string): string | undefined {
  if (name.length === 0) return undefined;
  const loaded = loadTables();
  return loaded.Symbol.unicodeByName.get(name) ?? loaded.ZapfDingbats.unicodeByName.get(name);
}
