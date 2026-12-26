import { PdfError } from '../cos/pdf-error.ts';
import { createContentTokenizer, nextContentToken, type TokenKind } from './content-tokenizer.ts';

export const MAX_TO_UNICODE_BYTES = 4 * 1024 * 1024;
export const MAX_TO_UNICODE_TOKENS = 1_000_000;
export const MAX_TO_UNICODE_ENTRIES = 256;
export const MAX_TO_UNICODE_ARRAY_ITEMS = 1024;

const UTF16_CODE_UNIT = 2;
const CODE_MASK = 0xff;
const CODE_UNIT_MODULUS = 0x10000;
const HEX_BASE = 256;
const END_BFCHAR = 'endbfchar';
const END_BFRANGE = 'endbfrange';

export type ToUnicodeResult = {
  readonly entries: readonly (string | undefined)[];
  readonly error: string | undefined;
};

type ParserState = {
  readonly tokenizer: ReturnType<typeof createContentTokenizer>;
  tokens: number;
  error: string | undefined;
  readonly entries: (string | undefined)[];
};

export function parseToUnicode(bytes: Uint8Array): ToUnicodeResult {
  const entries: (string | undefined)[] = [];
  for (let index = 0; index < MAX_TO_UNICODE_ENTRIES; index++) entries.push(undefined);
  if (bytes.length > MAX_TO_UNICODE_BYTES) {
    return {
      entries,
      error: `El CMap /ToUnicode supera el tope de ${MAX_TO_UNICODE_BYTES} bytes`,
    };
  }
  const state: ParserState = {
    tokenizer: createContentTokenizer(bytes),
    tokens: 0,
    error: undefined,
    entries,
  };
  try {
    parseCmap(state);
  } catch (error) {
    if (error instanceof PdfError) state.error = error.message;
    else throw error;
  }
  return { entries, error: state.error };
}

function advanceToken(state: ParserState): TokenKind | undefined {
  if (state.tokens >= MAX_TO_UNICODE_TOKENS) {
    if (state.error === undefined) {
      state.error = `El CMap /ToUnicode supera el tope de ${MAX_TO_UNICODE_TOKENS} tokens`;
    }
    return undefined;
  }
  state.tokens += 1;
  return nextContentToken(state.tokenizer);
}

function parseCmap(state: ParserState): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined || kind === 'end') return;
    if (state.error !== undefined) return;
    if (kind !== 'operator') continue;
    const operator = state.tokenizer.token.text;
    if (operator === 'beginbfchar') parseBfChar(state);
    else if (operator === 'beginbfrange') parseBfRange(state);
  }
}

function decodeSingleByteCode(bytes: Uint8Array): number | undefined {
  if (bytes.length !== 1) return undefined;
  const value = bytes[0];
  if (value === undefined) return undefined;
  return value & CODE_MASK;
}

function decodeUtf16Units(bytes: Uint8Array): number[] | undefined {
  if (bytes.length % UTF16_CODE_UNIT !== 0) return undefined;
  const units: number[] = [];
  for (let index = 0; index < bytes.length; index += UTF16_CODE_UNIT) {
    const high = bytes[index];
    const low = bytes[index + 1];
    if (high === undefined || low === undefined) return undefined;
    units.push(high * HEX_BASE + low);
  }
  return units;
}

function decodeUtf16(bytes: Uint8Array): string | undefined {
  const units = decodeUtf16Units(bytes);
  if (units === undefined) return undefined;
  let result = '';
  for (const unit of units) result += String.fromCharCode(unit);
  return result;
}

function unitsWithIncrement(units: readonly number[], increment: number): string {
  if (units.length === 0) return '';
  let result = '';
  for (let index = 0; index < units.length - 1; index++) {
    const unit = units[index];
    if (unit !== undefined) result += String.fromCharCode(unit);
  }
  const last = units[units.length - 1];
  const value = ((last ?? 0) + increment) % CODE_UNIT_MODULUS;
  return result + String.fromCharCode(value);
}

function parseBfChar(state: ParserState): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined || kind === 'end') return;
    if (kind === 'operator') {
      if (state.tokenizer.token.text === END_BFCHAR) return;
      continue;
    }
    if (kind !== 'string') continue;
    const source = state.tokenizer.token.bytes;
    const destinationKind = advanceToken(state);
    if (destinationKind === undefined || destinationKind === 'end') return;
    if (destinationKind === 'operator') {
      if (state.tokenizer.token.text === END_BFCHAR) return;
      continue;
    }
    if (destinationKind !== 'string') continue;
    const destination = state.tokenizer.token.bytes;
    const code = decodeSingleByteCode(source);
    if (code === undefined) continue;
    const value = decodeUtf16(destination);
    if (value === undefined) continue;
    state.entries[code] = value;
  }
}

function parseBfRange(state: ParserState): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined || kind === 'end') return;
    if (kind === 'operator') {
      if (state.tokenizer.token.text === END_BFRANGE) return;
      continue;
    }
    if (kind !== 'string') continue;
    const startBytes = state.tokenizer.token.bytes;
    const endKind = advanceToken(state);
    if (endKind === undefined || endKind === 'end') return;
    if (endKind === 'operator') {
      if (state.tokenizer.token.text === END_BFRANGE) return;
      continue;
    }
    if (endKind !== 'string') continue;
    const endBytes = state.tokenizer.token.bytes;
    const destinationKind = advanceToken(state);
    if (destinationKind === undefined || destinationKind === 'end') return;
    if (destinationKind === 'operator') {
      if (state.tokenizer.token.text === END_BFRANGE) return;
      continue;
    }
    const start = decodeSingleByteCode(startBytes);
    const end = decodeSingleByteCode(endBytes);
    if (destinationKind === 'string') {
      const destination = state.tokenizer.token.bytes;
      if (start !== undefined && end !== undefined) {
        mapRangeString(state, start, end, destination);
      }
      continue;
    }
    if (destinationKind === 'array-open') {
      const destinations = readStringArray(state);
      if (destinations === undefined) return;
      if (start !== undefined && end !== undefined) {
        mapRangeArray(state, start, end, destinations);
      }
    }
  }
}

function readStringArray(state: ParserState): readonly (Uint8Array | undefined)[] | undefined {
  const items: (Uint8Array | undefined)[] = [];
  let depth = 0;
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined || kind === 'end') return undefined;
    if (kind === 'operator') {
      if (state.tokenizer.token.text === END_BFRANGE) return undefined;
      continue;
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
      if (state.error === undefined) {
        state.error = `El array de /ToUnicode supera el tope de ${MAX_TO_UNICODE_ARRAY_ITEMS} elementos`;
      }
      return undefined;
    }
    items.push(state.tokenizer.token.bytes);
  }
}

function mapRangeString(
  state: ParserState,
  start: number,
  end: number,
  destination: Uint8Array,
): void {
  if (start > end) return;
  const units = decodeUtf16Units(destination);
  if (units === undefined) return;
  const from = Math.max(0, start);
  const to = Math.min(MAX_TO_UNICODE_ENTRIES - 1, end);
  for (let code = from; code <= to; code++) {
    state.entries[code] = unitsWithIncrement(units, code - start);
  }
}

function mapRangeArray(
  state: ParserState,
  start: number,
  end: number,
  destinations: readonly (Uint8Array | undefined)[],
): void {
  if (start > end) return;
  const from = Math.max(0, start);
  const to = Math.min(MAX_TO_UNICODE_ENTRIES - 1, end);
  for (let code = from; code <= to; code++) {
    const destination = destinations[code - start];
    if (destination === undefined) continue;
    const value = decodeUtf16(destination);
    if (value !== undefined) state.entries[code] = value;
  }
}
