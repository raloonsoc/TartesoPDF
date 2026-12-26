import { FontError } from './font-error.ts';

export const MAX_PROGRAM_BYTES = 32 * 1024 * 1024;

export const MAX_CHARSTRING_BYTES = 1024 * 1024;

export const EEXEC_KEY = 55665;

const CHARSTRING_KEY = 4330;

const CIPHER_MULTIPLIER = 52845;

const CIPHER_ADDEND = 22719;

const CIPHER_MODULUS = 0x1_0000;

export const RANDOM_PREFIX_LENGTH = 4;

const DECIMAL_RADIX = 10;

export type Token = {
  readonly kind: 'name' | 'word' | 'delimiter';
  readonly value: string;
};

function isWhitespace(byte: number): boolean {
  return byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
}

function isDelimiter(byte: number): boolean {
  return (
    byte === 0x28 ||
    byte === 0x29 ||
    byte === 0x3c ||
    byte === 0x3e ||
    byte === 0x5b ||
    byte === 0x5d ||
    byte === 0x7b ||
    byte === 0x7d ||
    byte === 0x2f ||
    byte === 0x25
  );
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let value = '';
  for (let index = start; index < end; index++) value += String.fromCharCode(bytes[index] ?? 0);
  return value;
}

export function parseInteger(text: string): number | undefined {
  if (!/^[+-]?\d+$/.test(text)) return undefined;
  const value = Number.parseInt(text, DECIMAL_RADIX);
  return Number.isFinite(value) ? value : undefined;
}

export function parseReal(text: string): number | undefined {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

function skipComment(bytes: Uint8Array, position: number, limit: number): number {
  let cursor = position;
  while (cursor < limit && bytes[cursor] !== 10 && bytes[cursor] !== 13) cursor++;
  return cursor;
}

function skipLiteralString(bytes: Uint8Array, position: number, limit: number): number {
  let cursor = position + 1;
  let depth = 1;
  while (cursor < limit && depth > 0) {
    const byte = bytes[cursor] ?? 0;
    if (byte === 0x5c) {
      cursor += 2;
      continue;
    }
    if (byte === 0x28) depth++;
    else if (byte === 0x29) depth--;
    cursor++;
  }
  return cursor;
}

export function nextToken(
  bytes: Uint8Array,
  start: number,
  limit: number,
): { token?: Token; next: number } {
  let position = start;
  while (position < limit) {
    const byte = bytes[position] ?? 0;
    if (isWhitespace(byte)) {
      position++;
      continue;
    }
    if (byte === 0x25) {
      position = skipComment(bytes, position, limit);
      continue;
    }
    break;
  }
  if (position >= limit) return { next: limit };
  const byte = bytes[position] ?? 0;
  if (byte === 0x28) {
    return { token: { kind: 'word', value: '' }, next: skipLiteralString(bytes, position, limit) };
  }
  if (byte === 0x3c) {
    if (bytes[position + 1] === 0x3c) {
      return { token: { kind: 'delimiter', value: '<<' }, next: position + 2 };
    }
    let cursor = position + 1;
    while (cursor < limit && bytes[cursor] !== 0x3e) cursor++;
    return { token: { kind: 'word', value: '' }, next: Math.min(limit, cursor + 1) };
  }
  if (byte === 0x2f) {
    let cursor = position + 1;
    while (cursor < limit) {
      const current = bytes[cursor] ?? 0;
      if (isWhitespace(current) || isDelimiter(current)) break;
      cursor++;
    }
    return {
      token: { kind: 'name', value: ascii(bytes, position + 1, cursor) },
      next: cursor,
    };
  }
  if (isDelimiter(byte)) {
    return { token: { kind: 'delimiter', value: String.fromCharCode(byte) }, next: position + 1 };
  }
  let cursor = position;
  while (cursor < limit) {
    const current = bytes[cursor] ?? 0;
    if (isWhitespace(current) || isDelimiter(current)) break;
    cursor++;
  }
  return { token: { kind: 'word', value: ascii(bytes, position, cursor) }, next: cursor };
}

export function skipOneWhitespace(bytes: Uint8Array, position: number): number {
  const byte = bytes[position];
  if (byte === undefined) return position;
  if (byte === 13 && bytes[position + 1] === 10) return position + 2;
  if (isWhitespace(byte)) return position + 1;
  return position;
}

export function findEexec(bytes: Uint8Array): number {
  let index = 0;
  let inComment = false;
  while (index < bytes.length) {
    const byte = bytes[index] ?? 0;
    if (inComment) {
      if (byte === 10 || byte === 13) inComment = false;
      index++;
      continue;
    }
    if (byte === 0x25) {
      inComment = true;
      index++;
      continue;
    }
    if (byte === 0x28) {
      index = skipLiteralString(bytes, index, bytes.length);
      continue;
    }
    if (byte === 0x65 && ascii(bytes, index, index + 5) === 'eexec') {
      const before = index === 0 ? 32 : (bytes[index - 1] ?? 0);
      const after = bytes[index + 5];
      if (
        (isWhitespace(before) || isDelimiter(before)) &&
        (after === undefined || isWhitespace(after) || isDelimiter(after))
      ) {
        return index;
      }
    }
    index++;
  }
  throw new FontError('La fuente Type 1 no contiene la sección eexec');
}

function hexValue(byte: number): number {
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
  if (byte >= 0x41 && byte <= 0x46) return byte - 0x41 + 10;
  if (byte >= 0x61 && byte <= 0x66) return byte - 0x61 + 10;
  return -1;
}

function decodeHexEexec(bytes: Uint8Array, start: number, end: number): Uint8Array {
  let digits = 0;
  for (let index = start; index < end; index++) {
    const byte = bytes[index] ?? 0;
    if (isWhitespace(byte)) continue;
    if (hexValue(byte) < 0) break;
    digits++;
  }
  if (digits % 2 !== 0)
    throw new FontError('Sección eexec Type 1 hexadecimal con un nibble suelto');
  const outputLength = digits / 2;
  if (outputLength <= RANDOM_PREFIX_LENGTH) throw new FontError('Sección eexec Type 1 truncada');
  if (outputLength > MAX_PROGRAM_BYTES)
    throw new FontError('Sección eexec Type 1 demasiado grande');
  const output = new Uint8Array(outputLength);
  let nibble = -1;
  let written = 0;
  for (let index = start; index < end && written < outputLength; index++) {
    const byte = bytes[index] ?? 0;
    if (isWhitespace(byte)) continue;
    const value = hexValue(byte);
    if (value < 0) break;
    if (nibble < 0) nibble = value;
    else {
      output[written] = (nibble << 4) | value;
      written++;
      nibble = -1;
    }
  }
  return output;
}

export function decodeEexecData(bytes: Uint8Array, start: number): Uint8Array {
  const maxCheck = Math.min(bytes.length, start + 64);
  let hexDigits = 0;
  let sawNonHex = false;
  for (let index = start; index < maxCheck; index++) {
    const byte = bytes[index] ?? 0;
    if (isWhitespace(byte)) continue;
    if (hexValue(byte) >= 0) {
      hexDigits++;
      if (hexDigits >= 8) break;
    } else {
      sawNonHex = true;
      break;
    }
  }
  const isHex = hexDigits >= 8 || (!sawNonHex && hexDigits >= 4);
  if (!isHex) {
    const length = bytes.length - start;
    if (length <= RANDOM_PREFIX_LENGTH) throw new FontError('Sección eexec Type 1 truncada');
    if (length > MAX_PROGRAM_BYTES) throw new FontError('Sección eexec Type 1 demasiado grande');
    return bytes.subarray(start);
  }
  let marker = -1;
  for (let index = start; index + 11 <= bytes.length; index++) {
    if (
      bytes[index] === 0x63 &&
      bytes[index + 1] === 0x6c &&
      bytes[index + 2] === 0x65 &&
      bytes[index + 3] === 0x61 &&
      bytes[index + 4] === 0x72 &&
      bytes[index + 5] === 0x74 &&
      bytes[index + 6] === 0x6f &&
      bytes[index + 7] === 0x6d &&
      bytes[index + 8] === 0x61 &&
      bytes[index + 9] === 0x72 &&
      bytes[index + 10] === 0x6b
    ) {
      marker = index;
      break;
    }
  }
  return decodeHexEexec(bytes, start, marker === -1 ? bytes.length : marker);
}

export function decryptCipher(ciphertext: Uint8Array, key: number): Uint8Array {
  const output = new Uint8Array(ciphertext.length);
  let current = key;
  for (let index = 0; index < ciphertext.length; index++) {
    const cipher = ciphertext[index] ?? 0;
    output[index] = (cipher ^ (current >> 8)) & 0xff;
    current = ((cipher + current) * CIPHER_MULTIPLIER + CIPHER_ADDEND) & 0xffff;
    if (current >= CIPHER_MODULUS) current -= CIPHER_MODULUS;
  }
  return output;
}

export function decryptCharstring(ciphertext: Uint8Array, lenIV: number): Uint8Array {
  if (lenIV === -1) return ciphertext;
  if (ciphertext.length < lenIV) {
    throw new FontError('Charstring Type 1 más corta que lenIV');
  }
  const plain = decryptCipher(ciphertext, CHARSTRING_KEY);
  return plain.slice(lenIV);
}

const PFB_ASCII_SEGMENT = 1;

const PFB_BINARY_SEGMENT = 2;

const PFB_END_SEGMENT = 3;

const PFB_SEGMENT_HEADER = 6;
const MAX_PFB_SEGMENTS = 4096;

export function unwrapPfb(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 2 || bytes[0] !== 0x80 || bytes[1] !== PFB_ASCII_SEGMENT) return bytes;
  const parts: Uint8Array[] = [];
  let total = 0;
  let hasBinary = false;
  let position = 0;
  while (position + 2 <= bytes.length) {
    if (bytes[position] !== 0x80) throw new FontError('Marcador de segmento PFB inválido');
    const segmentType = bytes[position + 1] ?? 0;
    if (segmentType === PFB_END_SEGMENT) break;
    if (parts.length >= MAX_PFB_SEGMENTS) throw new FontError('Demasiados segmentos PFB');
    if (segmentType !== PFB_ASCII_SEGMENT && segmentType !== PFB_BINARY_SEGMENT) {
      throw new FontError(`Segmento PFB desconocido: ${segmentType}`);
    }
    if (position + PFB_SEGMENT_HEADER > bytes.length) throw new FontError('Cabecera PFB truncada');
    const length =
      (bytes[position + 2] ?? 0) |
      ((bytes[position + 3] ?? 0) << 8) |
      ((bytes[position + 4] ?? 0) << 16) |
      ((bytes[position + 5] ?? 0) << 24);
    if (
      hasBinary &&
      segmentType === PFB_ASCII_SEGMENT &&
      position + PFB_SEGMENT_HEADER === bytes.length &&
      length > 0
    )
      break;
    if (length < 0 || position + PFB_SEGMENT_HEADER + length > bytes.length) {
      throw new FontError('Segmento PFB truncado');
    }
    if (segmentType === PFB_BINARY_SEGMENT && length > 0) hasBinary = true;
    total += length;
    if (total > MAX_PROGRAM_BYTES)
      throw new FontError('El programa Type 1 PFB supera el tamaño máximo');
    parts.push(
      bytes.subarray(position + PFB_SEGMENT_HEADER, position + PFB_SEGMENT_HEADER + length),
    );
    position += PFB_SEGMENT_HEADER + length;
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
