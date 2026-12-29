import { TOKEN_BOUNDARY } from './content-tokenizer.ts';

const MAX_LOOKAHEAD_BYTES = 1 << 16;
const PERCENT = 0x25;
const OPEN_PARENTHESIS = 0x28;
const CLOSE_PARENTHESIS = 0x29;
const SLASH = 0x2f;
const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
const BACKSLASH = 0x5c;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;

const TEXT_LIMITS = operatorCodes(['BT', 'ET']);
const STATE_CHANGES = operatorCodes(['gs', 'Q', 'Do', 'BI']);

type ContentPosition = {
  readonly bytes: Uint8Array;
  readonly position: number;
};

export function textMayChangeState({ bytes, position }: ContentPosition): boolean {
  const limit = Math.min(bytes.length, position + MAX_LOOKAHEAD_BYTES);
  let at = position;
  while (at < limit) {
    const byte = bytes[at] ?? 0;
    if (byte === OPEN_PARENTHESIS) at = stringEnd(bytes, at + 1, limit);
    else if (byte === PERCENT) at = commentEnd(bytes, at + 1, limit);
    else if (byte === SLASH) at = regularEnd(bytes, at + 1, limit);
    else if (byte === LESS_THAN && bytes[at + 1] === LESS_THAN) at += 2;
    else if (byte === LESS_THAN) at = hexEnd(bytes, at + 1, limit);
    else if (TOKEN_BOUNDARY[byte] === 1) at += 1;
    else {
      const end = regularEnd(bytes, at + 1, limit);
      const code = operatorCode(byte, bytes[at + 1] ?? 0, end - at);
      if (TEXT_LIMITS.includes(code)) return false;
      if (STATE_CHANGES.includes(code)) return true;
      at = end;
    }
  }
  return true;
}

function operatorCodes(names: readonly string[]): readonly number[] {
  return names.map((name) => operatorCode(name.charCodeAt(0), name.charCodeAt(1), name.length));
}

function operatorCode(first: number, second: number, length: number): number {
  if (length === 1) return first;
  return length === 2 ? (first << 8) | second : 0;
}

function regularEnd(bytes: Uint8Array, from: number, limit: number): number {
  let at = from;
  while (at < limit && TOKEN_BOUNDARY[bytes[at] ?? 0] !== 1) at += 1;
  return at;
}

function stringEnd(bytes: Uint8Array, from: number, limit: number): number {
  let depth = 1;
  let at = from;
  while (at < limit && depth > 0) {
    const byte = bytes[at];
    if (byte === BACKSLASH) at += 1;
    else if (byte === OPEN_PARENTHESIS) depth += 1;
    else if (byte === CLOSE_PARENTHESIS) depth -= 1;
    at += 1;
  }
  return at;
}

function hexEnd(bytes: Uint8Array, from: number, limit: number): number {
  let at = from;
  while (at < limit && bytes[at] !== GREATER_THAN) at += 1;
  return at + 1;
}

function commentEnd(bytes: Uint8Array, from: number, limit: number): number {
  let at = from;
  while (at < limit && bytes[at] !== LINE_FEED && bytes[at] !== CARRIAGE_RETURN) at += 1;
  return at;
}
