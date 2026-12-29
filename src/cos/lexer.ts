import { latin1, readShortInteger } from './byte-text.ts';
import { PdfError } from './pdf-error.ts';

export type Token =
  | { kind: 'number'; value: number; isInteger: boolean }
  | { kind: 'name'; value: string }
  | { kind: 'string'; bytes: Uint8Array }
  | { kind: 'keyword'; value: string }
  | { kind: 'array-open' }
  | { kind: 'array-close' }
  | { kind: 'dictionary-open' }
  | { kind: 'dictionary-close' }
  | { kind: 'end' };

const NUMBER_PATTERN = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/;
const END_OF_OBJECT = 'endobj';
const MAX_LINE_ENDING_BYTES_BEFORE_OBJECT = 4;
const MAX_WHITESPACE_BEFORE_OBJECT = 64;
const MAX_HEADER_BYTES = 1024;
const MAX_BINARY_MARKER_END = 160;
const PERCENT = 0x25;
const FIRST_NON_ASCII_BYTE = 0x80;
const PLUS = 0x2b;
const MINUS = 0x2d;
const DOT = 0x2e;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const OPEN_PARENTHESIS = 0x28;
const CLOSE_PARENTHESIS = 0x29;
const NUMBER_SIGN = 0x23;
const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
const BACKSLASH = 0x5c;
const OCTAL_RADIX = 8;
const MAX_OCTAL_DIGITS = 3;
const HEX_RADIX = 16;
const INITIAL_STRING_CAPACITY = 64;

const ESCAPED_BYTES: Readonly<Record<number, number>> = {
  110: LINE_FEED,
  114: CARRIAGE_RETURN,
  116: 0x09,
  98: 0x08,
  102: 0x0c,
};

export function isWhitespace(byte: number): boolean {
  return (
    byte === 0 ||
    byte === 9 ||
    byte === LINE_FEED ||
    byte === 12 ||
    byte === CARRIAGE_RETURN ||
    byte === 32
  );
}

function isDelimiter(byte: number): boolean {
  switch (byte) {
    case 0x25:
    case OPEN_PARENTHESIS:
    case CLOSE_PARENTHESIS:
    case 0x2f:
    case LESS_THAN:
    case GREATER_THAN:
    case 0x5b:
    case 0x5d:
    case 0x7b:
    case 0x7d:
      return true;
    default:
      return false;
  }
}

function hexDigit(byte: number | undefined): number | undefined {
  if (byte === undefined) return undefined;
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
  if (byte >= 0x41 && byte <= 0x46) return byte - 0x41 + 10;
  if (byte >= 0x61 && byte <= 0x66) return byte - 0x61 + 10;
  return undefined;
}

function octalDigit(byte: number | undefined): number | undefined {
  if (byte === undefined || byte < 0x30 || byte > 0x37) return undefined;
  return byte - 0x30;
}

function isDigit(byte: number | undefined): boolean {
  return byte !== undefined && byte >= 0x30 && byte <= 0x39;
}

function isLineEnding(byte: number | undefined): boolean {
  return byte === LINE_FEED || byte === CARRIAGE_RETURN;
}

function isNumberByte(byte: number | undefined): boolean {
  return isDigit(byte) || byte === PLUS || byte === MINUS || byte === DOT;
}

function isTokenBoundary(byte: number | undefined): boolean {
  return byte === undefined || isWhitespace(byte) || isDelimiter(byte);
}

class StringBytes {
  private bytes: Uint8Array;
  private length = 0;

  constructor(private readonly capacity: number) {
    this.bytes = new Uint8Array(Math.min(capacity, INITIAL_STRING_CAPACITY));
  }

  append(byte: number): void {
    if (this.length === this.bytes.length) {
      const grown = new Uint8Array(Math.min(this.capacity, this.bytes.length * 2));
      grown.set(this.bytes);
      this.bytes = grown;
    }
    this.bytes[this.length] = byte;
    this.length += 1;
  }

  view(): Uint8Array {
    return this.bytes.subarray(0, this.length);
  }
}

export class Lexer {
  private start = 0;
  private reached = 0;

  constructor(
    private readonly bytes: Uint8Array,
    public position = 0,
  ) {}

  get furthest(): number {
    return Math.max(this.reached, this.position);
  }

  rewind(position: number): void {
    this.reached = this.furthest;
    this.position = position;
  }

  get tokenStart(): number {
    return this.start;
  }

  get tokenStartsWithDigit(): boolean {
    return isDigit(this.bytes[this.start]);
  }

  seekUnsignedIntegerStart(): boolean {
    const origin = this.position;
    const limit = origin + MAX_LINE_ENDING_BYTES_BEFORE_OBJECT;
    while (this.position < limit && isLineEnding(this.bytes[this.position])) this.position += 1;
    if (!isDigit(this.bytes[this.position])) return false;
    if (this.position > origin) return this.followsEndOfObject() || this.followsFileHeader();
    const previous = this.bytes[this.position - 1];
    return isTokenBoundary(previous) || (!isNumberByte(previous) && this.isOnBinaryMarkerLine());
  }

  private followsEndOfObject(): boolean {
    const limit = Math.max(0, this.position - MAX_WHITESPACE_BEFORE_OBJECT);
    let end = this.position;
    while (end > limit && isWhitespace(this.bytes[end - 1] ?? 0)) end -= 1;
    const start = end - END_OF_OBJECT.length;
    return start >= 0 && latin1(this.bytes, start, end) === END_OF_OBJECT;
  }

  private followsFileHeader(): boolean {
    if (this.position > MAX_HEADER_BYTES || this.bytes[0] !== PERCENT) return false;
    return this.bytes
      .subarray(0, this.position)
      .every(
        (byte, index, header) =>
          (index > 0 && !isLineEnding(header[index - 1])) || byte === PERCENT || isLineEnding(byte),
      );
  }

  private isOnBinaryMarkerLine(): boolean {
    if (this.position > MAX_BINARY_MARKER_END || this.bytes[0] !== PERCENT) return false;
    const header = this.bytes.subarray(0, this.position);
    const headerEnd = header.findIndex(isLineEnding);
    if (headerEnd < 0) return false;
    let start = headerEnd;
    while (isLineEnding(header[start])) start += 1;
    const line = header.subarray(start);
    if (line.some(isLineEnding)) return false;
    return line[0] === PERCENT || line.every((byte) => byte >= FIRST_NON_ASCII_BYTE);
  }

  tryReadUnsignedInteger(): number | undefined {
    this.skipWhitespaceAndComments();
    const start = this.position;
    while (isDigit(this.bytes[this.position])) this.position += 1;
    if (start === this.position || !isTokenBoundary(this.bytes[this.position])) return undefined;
    const value =
      readShortInteger(this.bytes, start, this.position) ??
      Number(latin1(this.bytes, start, this.position));
    return Number.isFinite(value) ? value : undefined;
  }

  consumeKeyword(keyword: string): boolean {
    this.skipWhitespaceAndComments();
    return this.consumeKeywordAtPosition(keyword);
  }

  consumeKeywordAtPosition(keyword: string): boolean {
    for (let offset = 0; offset < keyword.length; offset += 1) {
      if (this.bytes[this.position + offset] !== keyword.charCodeAt(offset)) return false;
    }
    const end = this.position + keyword.length;
    if (!isTokenBoundary(this.bytes[end])) return false;
    this.position = end;
    return true;
  }

  consumeLineEnding(): boolean {
    if (!this.consumeByte(CARRIAGE_RETURN)) return this.consumeByte(LINE_FEED);
    this.consumeByte(LINE_FEED);
    return true;
  }

  nextToken(): Token {
    this.skipWhitespaceAndComments();
    this.start = this.position;
    const byte = this.bytes[this.position];
    if (byte === undefined) return { kind: 'end' };
    this.position += 1;

    switch (byte) {
      case 0x2f:
        return { kind: 'name', value: this.readName() };
      case OPEN_PARENTHESIS:
        return { kind: 'string', bytes: this.readLiteralString() };
      case LESS_THAN:
        if (this.consumeByte(LESS_THAN)) return { kind: 'dictionary-open' };
        return { kind: 'string', bytes: this.readHexString() };
      case GREATER_THAN:
        if (this.consumeByte(GREATER_THAN)) return { kind: 'dictionary-close' };
        throw new PdfError('Cierre de diccionario incompleto', this.start);
      case CLOSE_PARENTHESIS:
        throw new PdfError('Paréntesis de cierre inesperado', this.start);
      case 0x5b:
        return { kind: 'array-open' };
      case 0x5d:
        return { kind: 'array-close' };
      case 0x7b:
      case 0x7d:
        return { kind: 'keyword', value: String.fromCharCode(byte) };
      default:
        return this.readRegularToken();
    }
  }

  private consumeByte(byte: number): boolean {
    if (this.bytes[this.position] !== byte) return false;
    this.position += 1;
    return true;
  }

  private skipWhitespaceAndComments(): void {
    for (
      let byte = this.bytes[this.position];
      byte !== undefined;
      byte = this.bytes[this.position]
    ) {
      if (isWhitespace(byte)) {
        this.position += 1;
      } else if (byte === 0x25) {
        this.position += 1;
        while (this.position < this.bytes.length) {
          const commentByte = this.bytes[this.position];
          if (commentByte === LINE_FEED || commentByte === CARRIAGE_RETURN) break;
          this.position += 1;
        }
      } else {
        return;
      }
    }
  }

  private scanWord(): void {
    for (
      let byte = this.bytes[this.position];
      byte !== undefined;
      byte = this.bytes[this.position]
    ) {
      if (isWhitespace(byte) || isDelimiter(byte)) return;
      this.position += 1;
    }
  }

  private readRegularToken(): Token {
    this.scanWord();
    const integer = readShortInteger(this.bytes, this.start, this.position);
    if (integer !== undefined) return { kind: 'number', value: integer, isInteger: true };
    let value = latin1(this.bytes, this.start, this.position);
    if (!NUMBER_PATTERN.test(value)) {
      const glued = value.endsWith(END_OF_OBJECT) ? value.slice(0, -END_OF_OBJECT.length) : '';
      if (!NUMBER_PATTERN.test(glued)) return { kind: 'keyword', value };
      this.position -= END_OF_OBJECT.length;
      value = glued;
    }
    const number = Number(value);
    if (!Number.isFinite(number)) throw new PdfError('Número fuera de rango', this.start);
    return { kind: 'number', value: number, isInteger: !value.includes('.') };
  }

  private readName(): string {
    let start = this.position;
    this.scanWord();
    const end = this.position;
    let value = '';
    for (let offset = start; offset + 2 < end; offset += 1) {
      if (this.bytes[offset] !== NUMBER_SIGN) continue;
      const high = hexDigit(this.bytes[offset + 1]);
      const low = hexDigit(this.bytes[offset + 2]);
      if (high === undefined || low === undefined) continue;
      value += latin1(this.bytes, start, offset) + String.fromCharCode(high * HEX_RADIX + low);
      offset += 2;
      start = offset + 1;
    }
    return value + latin1(this.bytes, start, end);
  }

  private readLiteralString(): Uint8Array {
    const result = new StringBytes(this.bytes.length - this.position);
    let depth = 1;
    for (
      let byte = this.bytes[this.position];
      byte !== undefined;
      byte = this.bytes[this.position]
    ) {
      this.position += 1;
      switch (byte) {
        case OPEN_PARENTHESIS:
          depth += 1;
          break;
        case CLOSE_PARENTHESIS:
          depth -= 1;
          if (depth === 0) return result.view();
          break;
        case CARRIAGE_RETURN:
          this.consumeByte(LINE_FEED);
          byte = LINE_FEED;
          break;
        case BACKSLASH:
          byte = this.readEscape();
          break;
      }
      if (byte !== undefined) result.append(byte);
    }
    throw new PdfError('Cadena literal sin cerrar', this.start);
  }

  private readEscape(): number | undefined {
    const byte = this.bytes[this.position];
    if (byte === undefined) return undefined;
    this.position += 1;
    if (byte === CARRIAGE_RETURN) {
      this.consumeByte(LINE_FEED);
      return undefined;
    }
    if (byte === LINE_FEED) return undefined;
    let value = octalDigit(byte);
    if (value === undefined) return ESCAPED_BYTES[byte] ?? byte;
    for (let count = 1; count < MAX_OCTAL_DIGITS; count += 1) {
      const digit = octalDigit(this.bytes[this.position]);
      if (digit === undefined) break;
      this.position += 1;
      value = value * OCTAL_RADIX + digit;
    }
    return value;
  }

  private readHexString(): Uint8Array {
    const result = new StringBytes(Math.floor((this.bytes.length - this.position) / 2));
    let high: number | undefined;
    for (
      let byte = this.bytes[this.position];
      byte !== undefined;
      byte = this.bytes[this.position]
    ) {
      const offset = this.position;
      this.position += 1;
      if (byte === GREATER_THAN) {
        if (high !== undefined) result.append(high * HEX_RADIX);
        return result.view();
      }
      if (isWhitespace(byte)) continue;
      const digit = hexDigit(byte);
      if (digit === undefined) throw new PdfError('Dígito hexadecimal inválido', offset);
      if (high === undefined) {
        high = digit;
      } else {
        result.append(high * HEX_RADIX + digit);
        high = undefined;
      }
    }
    throw new PdfError('Cadena hexadecimal sin cerrar', this.start);
  }
}
