import { isWhitespace, Lexer } from '../cos/lexer.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { canonicalOperatorName } from './operator-names.ts';

export type TokenKind =
  | 'end'
  | 'number'
  | 'name'
  | 'string'
  | 'boolean'
  | 'null'
  | 'operator'
  | 'array-open'
  | 'array-close'
  | 'dictionary-open'
  | 'dictionary-close'
  | 'malformed';

export type ContentToken = {
  kind: TokenKind;
  number: number;
  text: string;
  bytes: Uint8Array;
  boolean: boolean;
};

export type ContentTokenizer = {
  readonly bytes: Uint8Array;
  readonly lexer: Lexer;
  readonly token: ContentToken;
};

const BYTE_VALUES = 256;
const MAX_NUMBER_TOKEN_LENGTH = 64;
const DECIMAL_BASE = 10;
const MAX_OPERATOR_NAME_LENGTH = 32;

const PLUS = 0x2b;
const MINUS = 0x2d;
const DOT = 0x2e;
const ZERO = 0x30;
const NINE = 0x39;
const PERCENT = 0x25;
const OPEN_PARENTHESIS = 0x28;
const CLOSE_PARENTHESIS = 0x29;
const SLASH = 0x2f;
const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
const ARRAY_OPEN = 0x5b;
const ARRAY_CLOSE = 0x5d;
const BRACE_OPEN = 0x7b;
const BRACE_CLOSE = 0x7d;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;

export const TOKEN_BOUNDARY = new Uint8Array(BYTE_VALUES);
for (let byte = 0; byte < TOKEN_BOUNDARY.length; byte += 1) {
  if (isWhitespace(byte) || isDelimiter(byte)) TOKEN_BOUNDARY[byte] = 1;
}

const NOT_A_NUMBER = Symbol('not-a-number');
const MALFORMED_NUMBER = Symbol('malformed-number');

export function createContentTokenizer(bytes: Uint8Array): ContentTokenizer {
  return {
    bytes,
    lexer: new Lexer(bytes),
    token: {
      kind: 'end',
      number: 0,
      text: '',
      bytes: new Uint8Array(0),
      boolean: false,
    },
  };
}

export function nextContentToken(tokenizer: ContentTokenizer): TokenKind {
  skipTrivia(tokenizer);
  const { bytes, lexer, token } = tokenizer;
  const start = lexer.position;
  const byte = bytes[start];
  if (byte === undefined) {
    token.kind = 'end';
    return 'end';
  }

  switch (byte) {
    case SLASH:
    case OPEN_PARENTHESIS:
      return readLexerToken(tokenizer);
    case LESS_THAN:
      if (bytes[start + 1] === LESS_THAN) {
        lexer.position = start + 2;
        token.kind = 'dictionary-open';
        return 'dictionary-open';
      }
      return readLexerToken(tokenizer);
    case GREATER_THAN:
      if (bytes[start + 1] === GREATER_THAN) {
        lexer.position = start + 2;
        token.kind = 'dictionary-close';
        return 'dictionary-close';
      }
      lexer.position = start + 1;
      return malformed(tokenizer, 'Cierre de diccionario incompleto en el content stream');
    case ARRAY_OPEN:
      lexer.position = start + 1;
      token.kind = 'array-open';
      return 'array-open';
    case ARRAY_CLOSE:
      lexer.position = start + 1;
      token.kind = 'array-close';
      return 'array-close';
    case CLOSE_PARENTHESIS:
      lexer.position = start + 1;
      return malformed(tokenizer, 'Paréntesis de cierre inesperado en el content stream');
    case BRACE_OPEN:
    case BRACE_CLOSE:
      lexer.position = start + 1;
      return malformed(tokenizer, 'Delimitador inesperado en el content stream');
    default:
      return readRegularToken(tokenizer, start, scanRegularEnd(bytes, start));
  }
}

function skipTrivia(tokenizer: ContentTokenizer): void {
  const { bytes, lexer } = tokenizer;
  let position = lexer.position;
  while (position < bytes.length) {
    const byte = bytes[position];
    if (byte === undefined) break;
    if (isWhitespace(byte)) {
      position += 1;
      continue;
    }
    if (byte === PERCENT) {
      position += 1;
      while (position < bytes.length) {
        const commentByte = bytes[position];
        if (commentByte === LINE_FEED || commentByte === CARRIAGE_RETURN) break;
        position += 1;
      }
      continue;
    }
    break;
  }
  lexer.position = position;
}

function scanRegularEnd(bytes: Uint8Array, start: number): number {
  let position = start;
  while (position < bytes.length) {
    const byte = bytes[position];
    if (byte === undefined || TOKEN_BOUNDARY[byte] === 1) break;
    position += 1;
  }
  return position;
}

function readRegularToken(tokenizer: ContentTokenizer, start: number, end: number): TokenKind {
  const { bytes, lexer, token } = tokenizer;
  lexer.position = end;
  const length = end - start;
  const first = bytes[start] ?? 0;
  if (isNumericStart(first)) {
    if (length > MAX_NUMBER_TOKEN_LENGTH) {
      return malformed(tokenizer, 'Número demasiado largo en el content stream');
    }
    const parsed = parseNumber(bytes, start, end);
    if (parsed === NOT_A_NUMBER) {
      return malformed(tokenizer, 'Número inválido en el content stream');
    }
    if (parsed === MALFORMED_NUMBER) {
      return malformed(tokenizer, 'Número fuera de rango en el content stream');
    }
    token.kind = 'number';
    token.number = parsed;
    return 'number';
  }
  if (length === 4 && matchesAscii(bytes, start, 'true')) {
    token.kind = 'boolean';
    token.boolean = true;
    return 'boolean';
  }
  if (length === 5 && matchesAscii(bytes, start, 'false')) {
    token.kind = 'boolean';
    token.boolean = false;
    return 'boolean';
  }
  if (length === 4 && matchesAscii(bytes, start, 'null')) {
    token.kind = 'null';
    return 'null';
  }
  if (length <= 4) {
    const canonical = canonicalOperatorName(bytes, start, end);
    if (canonical !== undefined) {
      token.kind = 'operator';
      token.text = canonical;
      return 'operator';
    }
  }
  token.kind = 'operator';
  token.text = limitedText(bytes, start, end);
  return 'operator';
}

function readLexerToken(tokenizer: ContentTokenizer): TokenKind {
  const { lexer, token } = tokenizer;
  const start = lexer.position;
  try {
    const lexerToken = lexer.nextToken();
    if (lexerToken.kind === 'name') {
      token.kind = 'name';
      token.text = lexerToken.value;
      return 'name';
    }
    if (lexerToken.kind === 'string') {
      token.kind = 'string';
      token.bytes = lexerToken.bytes;
      return 'string';
    }
    return malformed(tokenizer, 'Se esperaba un nombre o una cadena en el content stream');
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    token.kind = 'malformed';
    token.text = error.message;
    if (lexer.position <= start) {
      lexer.position = Math.min(tokenizer.bytes.length, start + 1);
    }
    return 'malformed';
  }
}

function malformed(tokenizer: ContentTokenizer, message: string): TokenKind {
  tokenizer.token.kind = 'malformed';
  tokenizer.token.text = message;
  return 'malformed';
}

function parseNumber(
  bytes: Uint8Array,
  start: number,
  end: number,
): number | typeof NOT_A_NUMBER | typeof MALFORMED_NUMBER {
  let position = start;
  let sign = 1;
  const first = bytes[position];
  if (first === PLUS) position += 1;
  else if (first === MINUS) {
    sign = -1;
    position += 1;
  }
  let digitCount = 0;
  let fractionDigits = 0;
  let seenDot = false;
  let significand = 0;
  while (position < end) {
    const byte = bytes[position];
    if (byte === DOT) {
      if (seenDot) return NOT_A_NUMBER;
      seenDot = true;
      position += 1;
      continue;
    }
    if (byte === undefined || byte < ZERO || byte > NINE) return NOT_A_NUMBER;
    digitCount += 1;
    significand = significand * DECIMAL_BASE + (byte - ZERO);
    if (seenDot) fractionDigits += 1;
    position += 1;
  }
  if (digitCount === 0) return NOT_A_NUMBER;
  const value =
    fractionDigits === 0
      ? sign * significand
      : (sign * significand) / DECIMAL_BASE ** fractionDigits;
  if (!Number.isFinite(value)) return MALFORMED_NUMBER;
  return value === 0 ? 0 : value;
}

function isNumericStart(byte: number): boolean {
  return byte === PLUS || byte === MINUS || byte === DOT || (byte >= ZERO && byte <= NINE);
}

function matchesAscii(bytes: Uint8Array, start: number, text: string): boolean {
  for (let offset = 0; offset < text.length; offset += 1) {
    if (bytes[start + offset] !== text.charCodeAt(offset)) return false;
  }
  return true;
}

function limitedText(bytes: Uint8Array, start: number, end: number): string {
  const limit = Math.min(end, start + MAX_OPERATOR_NAME_LENGTH);
  let text = '';
  for (let position = start; position < limit; position += 1) {
    text += String.fromCharCode(bytes[position] ?? 0);
  }
  return limit < end ? `${text}…` : text;
}

function isDelimiter(byte: number): boolean {
  switch (byte) {
    case PERCENT:
    case OPEN_PARENTHESIS:
    case CLOSE_PARENTHESIS:
    case SLASH:
    case LESS_THAN:
    case GREATER_THAN:
    case ARRAY_OPEN:
    case ARRAY_CLOSE:
    case BRACE_OPEN:
    case BRACE_CLOSE:
      return true;
    default:
      return false;
  }
}
