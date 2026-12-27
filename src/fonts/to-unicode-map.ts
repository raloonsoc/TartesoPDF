import {
  bytesToBigEndian,
  createCmapTokenizer,
  nextCmapToken,
  type CmapTokenKind,
  type CmapTokenizer,
} from './cmap-lexer.ts';
import { buildRangeIndex, lookupRangeIndex, type RangeIndex } from './range-index.ts';

export const MAX_TO_UNICODE_BYTES = 4 * 1024 * 1024;
export const MAX_TO_UNICODE_TOKENS = 1_000_000;
export const MAX_TO_UNICODE_ENTRIES = 200_000;
export const MAX_TO_UNICODE_ARRAY_ITEMS = 1024;

const MAX_CODE_LENGTH = 4;
const CODE_UNIT_MODULUS = 0x10000;
const BYTES_PER_CODE_KEY = 0x1_0000_0000;
const UTF16_UNIT_SIZE = 2;

export type ToUnicodeMap = {
  lookup(code: number, length: number): string | undefined;
  targets(): Iterable<string>;
};

export type ParsedToUnicodeMap = {
  readonly map: ToUnicodeMap;
  readonly error: string | undefined;
};

type SingleEntry = {
  readonly text: string;
  readonly order: number;
};

type RangeValue =
  | {
      readonly kind: 'increment';
      readonly prefix: string;
      readonly lastUnit: number;
    }
  | {
      readonly kind: 'array';
      readonly values: readonly (string | undefined)[];
    };

type RangeEntry = {
  readonly start: number;
  readonly end: number;
  readonly value: RangeValue;
  readonly order: number;
};

type ParserState = {
  readonly tokenizer: CmapTokenizer;
  tokens: number;
  entries: number;
  order: number;
  error: string | undefined;
  fatal: boolean;
  readonly singles: Map<number, SingleEntry>;
  readonly rangesByLength: (RangeEntry[] | undefined)[];
};

function recordError(state: ParserState, message: string): void {
  if (state.error === undefined) state.error = message;
}

function diagnose(state: ParserState, message: string): void {
  recordError(state, message);
}

function fail(state: ParserState, message: string): void {
  recordError(state, message);
  state.fatal = true;
}

function advanceToken(state: ParserState): CmapTokenKind | undefined {
  if (state.tokens >= MAX_TO_UNICODE_TOKENS) {
    fail(state, `El CMap /ToUnicode supera el tope de ${MAX_TO_UNICODE_TOKENS} tokens`);
    return undefined;
  }
  state.tokens += 1;
  const kind = nextCmapToken(state.tokenizer);
  if (kind === 'error') {
    fail(state, `No se pudo leer /ToUnicode: ${state.tokenizer.token.text}`);
    return undefined;
  }
  return kind;
}

function countEntry(state: ParserState): boolean {
  state.entries += 1;
  if (state.entries > MAX_TO_UNICODE_ENTRIES) {
    fail(state, `El CMap /ToUnicode supera el tope de ${MAX_TO_UNICODE_ENTRIES} entradas`);
    return false;
  }
  return true;
}

function keyFor(length: number, code: number): number {
  return length * BYTES_PER_CODE_KEY + code;
}

function decodeUtf16Be(bytes: Uint8Array): string | undefined {
  if (bytes.length % UTF16_UNIT_SIZE !== 0) return undefined;
  let text = '';
  for (let index = 0; index < bytes.length; index += UTF16_UNIT_SIZE) {
    const high = bytes[index] ?? 0;
    const low = bytes[index + 1] ?? 0;
    text += String.fromCharCode(high * 256 + low);
  }
  return text;
}

function sourceCode(
  bytes: Uint8Array,
): { readonly length: number; readonly value: number } | undefined {
  if (bytes.length < 1 || bytes.length > MAX_CODE_LENGTH) return undefined;
  const value = bytesToBigEndian(bytes);
  if (value === undefined) return undefined;
  return { length: bytes.length, value };
}

function parseBfChar(state: ParserState): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined) return;
    if (kind === 'end') {
      fail(state, 'Bloque beginbfchar truncado en /ToUnicode');
      return;
    }
    if (kind === 'word' && state.tokenizer.token.text === 'endbfchar') return;
    if (kind !== 'string') continue;
    const sourceBytes = state.tokenizer.token.bytes;
    const destinationKind = advanceToken(state);
    if (destinationKind === undefined) return;
    if (destinationKind === 'end') {
      fail(state, 'Bloque beginbfchar truncado en /ToUnicode');
      return;
    }
    if (destinationKind === 'word' && state.tokenizer.token.text === 'endbfchar') {
      diagnose(state, 'Entrada bfchar incompleta en /ToUnicode');
      return;
    }
    if (destinationKind !== 'string') {
      diagnose(state, 'Entrada bfchar inválida en /ToUnicode');
      continue;
    }
    const destination = decodeUtf16Be(state.tokenizer.token.bytes);
    const source = sourceCode(sourceBytes);
    if (source === undefined || destination === undefined) {
      diagnose(state, 'Entrada bfchar inválida en /ToUnicode');
      continue;
    }
    if (!countEntry(state)) return;
    state.singles.set(keyFor(source.length, source.value), {
      text: destination,
      order: state.order,
    });
    state.order += 1;
  }
}

function readStringArray(state: ParserState): readonly (string | undefined)[] | undefined {
  const items: (string | undefined)[] = [];
  let depth = 0;
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined) return undefined;
    if (kind === 'end') {
      fail(state, 'Array de beginbfrange truncado en /ToUnicode');
      return undefined;
    }
    if (kind === 'word' && state.tokenizer.token.text === 'endbfrange') {
      diagnose(state, 'Array de beginbfrange incompleto en /ToUnicode');
      return undefined;
    }
    if (kind === 'array-open') {
      depth += 1;
      continue;
    }
    if (kind === 'array-close') {
      if (depth === 0) return items;
      depth -= 1;
      continue;
    }
    if (kind !== 'string' || depth !== 0) continue;
    if (items.length >= MAX_TO_UNICODE_ARRAY_ITEMS) {
      fail(
        state,
        `El array de /ToUnicode supera el tope de ${MAX_TO_UNICODE_ARRAY_ITEMS} elementos`,
      );
      return undefined;
    }
    items.push(decodeUtf16Be(state.tokenizer.token.bytes));
  }
}

function addRange(
  state: ParserState,
  startBytes: Uint8Array,
  endBytes: Uint8Array,
  value: RangeValue,
): void {
  const start = sourceCode(startBytes);
  const end = sourceCode(endBytes);
  if (
    start === undefined ||
    end === undefined ||
    start.length !== end.length ||
    start.value > end.value
  ) {
    diagnose(state, 'Rango bfrange inválido en /ToUnicode');
    return;
  }
  if (!countEntry(state)) return;
  let group = state.rangesByLength[start.length];
  if (group === undefined) {
    group = [];
    state.rangesByLength[start.length] = group;
  }
  group.push({ start: start.value, end: end.value, value, order: state.order });
  state.order += 1;
}

function parseBfRange(state: ParserState): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined) return;
    if (kind === 'end') {
      fail(state, 'Bloque beginbfrange truncado en /ToUnicode');
      return;
    }
    if (kind === 'word' && state.tokenizer.token.text === 'endbfrange') return;
    if (kind !== 'string') continue;
    const startBytes = state.tokenizer.token.bytes;
    const endKind = advanceToken(state);
    if (endKind === undefined) return;
    if (endKind === 'end') {
      fail(state, 'Bloque beginbfrange truncado en /ToUnicode');
      return;
    }
    if (endKind === 'word' && state.tokenizer.token.text === 'endbfrange') {
      diagnose(state, 'Entrada bfrange incompleta en /ToUnicode');
      return;
    }
    if (endKind !== 'string') {
      diagnose(state, 'Entrada bfrange inválida en /ToUnicode');
      continue;
    }
    const endBytes = state.tokenizer.token.bytes;
    const destinationKind = advanceToken(state);
    if (destinationKind === undefined) return;
    if (destinationKind === 'end') {
      fail(state, 'Bloque beginbfrange truncado en /ToUnicode');
      return;
    }
    if (destinationKind === 'word' && state.tokenizer.token.text === 'endbfrange') {
      diagnose(state, 'Entrada bfrange incompleta en /ToUnicode');
      return;
    }
    if (destinationKind === 'string') {
      const units = decodeUnits(state.tokenizer.token.bytes);
      if (units === undefined || units.length === 0) {
        diagnose(state, 'Destino bfrange inválido en /ToUnicode');
        continue;
      }
      let prefix = '';
      for (let index = 0; index < units.length - 1; index++) {
        prefix += String.fromCharCode(units[index] ?? 0);
      }
      const lastUnit = units[units.length - 1] ?? 0;
      addRange(state, startBytes, endBytes, { kind: 'increment', prefix, lastUnit });
      continue;
    }
    if (destinationKind === 'array-open') {
      const destinations = readStringArray(state);
      if (destinations === undefined) return;
      addRange(state, startBytes, endBytes, { kind: 'array', values: destinations });
      continue;
    }
    diagnose(state, 'Destino bfrange inválido en /ToUnicode');
  }
}

function decodeUnits(bytes: Uint8Array): number[] | undefined {
  if (bytes.length % UTF16_UNIT_SIZE !== 0) return undefined;
  const units: number[] = [];
  for (let index = 0; index < bytes.length; index += UTF16_UNIT_SIZE) {
    units.push((bytes[index] ?? 0) * 256 + (bytes[index + 1] ?? 0));
  }
  return units;
}

function skipBlock(state: ParserState, endWord: string): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined) return;
    if (kind === 'end') {
      fail(state, `Bloque ${endWord} truncado en /ToUnicode`);
      return;
    }
    if (kind === 'word' && state.tokenizer.token.text === endWord) return;
  }
}

function createMap(
  singles: ReadonlyMap<number, SingleEntry>,
  rangesByLength: readonly (readonly RangeEntry[] | undefined)[],
): ToUnicodeMap {
  const rangeIndexes: (RangeIndex<RangeEntry> | undefined)[] = new Array(MAX_CODE_LENGTH + 1);
  for (let length = 1; length <= MAX_CODE_LENGTH; length++) {
    const group = rangesByLength[length];
    if (group !== undefined) rangeIndexes[length] = buildRangeIndex(group);
  }

  return {
    lookup(code, length): string | undefined {
      if (
        !Number.isInteger(length) ||
        length < 1 ||
        length > MAX_CODE_LENGTH ||
        !Number.isInteger(code) ||
        code < 0 ||
        code >= 256 ** length
      ) {
        return undefined;
      }
      const single = singles.get(keyFor(length, code));
      const index = rangeIndexes[length];
      const bestRange = index === undefined ? undefined : lookupRangeIndex(index, code);
      const singleOrder = single?.order ?? -1;
      const rangeOrder = bestRange?.order ?? -1;
      if (single !== undefined && singleOrder >= rangeOrder) return single.text;
      if (bestRange === undefined) return undefined;
      const value = bestRange.value;
      if (value.kind === 'array') {
        return value.values[code - bestRange.start];
      }
      const delta = code - bestRange.start;
      const incremented = (value.lastUnit + delta) % CODE_UNIT_MODULUS;
      return value.prefix + String.fromCharCode(incremented);
    },
    *targets(): Iterable<string> {
      for (const single of singles.values()) yield single.text;
      for (const group of rangesByLength) {
        for (const { value } of group ?? []) {
          if (value.kind === 'increment') {
            yield value.prefix + String.fromCharCode(value.lastUnit);
            continue;
          }
          for (const text of value.values) if (text !== undefined) yield text;
        }
      }
    },
  };
}

export function parseToUnicodeMap(bytes: Uint8Array): ParsedToUnicodeMap {
  const emptyMap = createMap(new Map(), []);
  if (bytes.length > MAX_TO_UNICODE_BYTES) {
    return {
      map: emptyMap,
      error: `El CMap /ToUnicode supera el tope de ${MAX_TO_UNICODE_BYTES} bytes`,
    };
  }
  const state: ParserState = {
    tokenizer: createCmapTokenizer(bytes),
    tokens: 0,
    entries: 0,
    order: 0,
    error: undefined,
    fatal: false,
    singles: new Map(),
    rangesByLength: new Array(MAX_CODE_LENGTH + 1),
  };
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined || kind === 'end') break;
    if (kind !== 'word') continue;
    const word = state.tokenizer.token.text;
    if (word === 'beginbfchar') parseBfChar(state);
    else if (word === 'beginbfrange') parseBfRange(state);
    else if (
      word.length > 5 &&
      word !== 'begincmap' &&
      word !== 'endcmap' &&
      word.startsWith('begin')
    ) {
      skipBlock(state, `end${word.slice(5)}`);
    }
    if (state.fatal) break;
  }
  return {
    map: createMap(state.singles, state.rangesByLength),
    error: state.error,
  };
}
