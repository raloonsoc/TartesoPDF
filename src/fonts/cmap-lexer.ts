export type CmapTokenKind =
  | 'end'
  | 'word'
  | 'number'
  | 'name'
  | 'string'
  | 'array-open'
  | 'array-close'
  | 'dict-open'
  | 'dict-close'
  | 'error';

export type CmapToken = {
  kind: CmapTokenKind;
  text: string;
  bytes: Uint8Array;
  number: number;
};

export type CmapTokenizer = {
  readonly bytes: Uint8Array;
  position: number;
  readonly token: CmapToken;
};

export const MAX_CMAP_TOKEN_BYTES = 65_536;
const MAX_CMAP_NAME_LENGTH = 256;
const MAX_NUMBER_LENGTH = 64;

const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const HEX_OFFSET = 10;
const OCTAL_BASE = 8;
const HEX_BASE = 16;
const PAREN_OPEN = 0x28;
const PAREN_CLOSE = 0x29;
const SLASH = 0x2f;
const PERCENT = 0x25;
const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
const ARRAY_OPEN = 0x5b;
const ARRAY_CLOSE = 0x5d;
const BRACE_OPEN = 0x7b;
const BRACE_CLOSE = 0x7d;
const BACKSLASH = 0x5c;
const HASH = 0x23;

const WHITESPACE = new Uint8Array(256);
for (const byte of [0, 9, 10, 12, 13, 32]) WHITESPACE[byte] = 1;

const DELIMITER = new Uint8Array(256);
for (const byte of [
  PAREN_OPEN,
  PAREN_CLOSE,
  SLASH,
  PERCENT,
  LESS_THAN,
  GREATER_THAN,
  ARRAY_OPEN,
  ARRAY_CLOSE,
  BRACE_OPEN,
  BRACE_CLOSE,
]) {
  DELIMITER[byte] = 1;
}

export function createCmapTokenizer(bytes: Uint8Array): CmapTokenizer {
  return {
    bytes,
    position: 0,
    token: { kind: 'end', text: '', bytes: new Uint8Array(0), number: 0 },
  };
}

function setError(tokenizer: CmapTokenizer, message: string): CmapTokenKind {
  tokenizer.token.kind = 'error';
  tokenizer.token.text = message;
  tokenizer.token.bytes = new Uint8Array(0);
  tokenizer.token.number = 0;
  return 'error';
}

function skipTrivia(tokenizer: CmapTokenizer): void {
  const { bytes } = tokenizer;
  let position = tokenizer.position;
  while (position < bytes.length) {
    const byte = bytes[position];
    if (byte === undefined) break;
    if (WHITESPACE[byte] === 1) {
      position += 1;
      continue;
    }
    if (byte === PERCENT) {
      position += 1;
      while (position < bytes.length) {
        const commentByte = bytes[position];
        if (commentByte === 10 || commentByte === 13) break;
        position += 1;
      }
      continue;
    }
    break;
  }
  tokenizer.position = position;
}

function hexValue(byte: number): number {
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
  if (byte >= 0x41 && byte <= 0x46) return byte - 0x41 + HEX_OFFSET;
  if (byte >= 0x61 && byte <= 0x66) return byte - 0x61 + HEX_OFFSET;
  return -1;
}

function readHexString(tokenizer: CmapTokenizer, start: number): CmapTokenKind {
  const { bytes, token } = tokenizer;
  let position = start + 1;
  const values: number[] = [];
  let pending = -1;
  while (position < bytes.length) {
    const byte = bytes[position];
    position += 1;
    if (byte === undefined) break;
    if (byte === GREATER_THAN) {
      if (pending >= 0) values.push(pending << 4);
      if (values.length > MAX_CMAP_TOKEN_BYTES) {
        return setError(tokenizer, 'Cadena hexadecimal CMap demasiado larga');
      }
      tokenizer.position = position;
      token.kind = 'string';
      token.text = '';
      token.bytes = Uint8Array.from(values);
      token.number = 0;
      return 'string';
    }
    if (WHITESPACE[byte] === 1) continue;
    const value = hexValue(byte);
    if (value < 0) {
      return setError(tokenizer, `Dígito hexadecimal inválido en CMap: ${byte}`);
    }
    if (pending < 0) {
      pending = value;
      continue;
    }
    values.push(pending * HEX_BASE + value);
    pending = -1;
    if (values.length > MAX_CMAP_TOKEN_BYTES) {
      return setError(tokenizer, 'Cadena hexadecimal CMap demasiado larga');
    }
  }
  return setError(tokenizer, 'Cadena hexadecimal CMap truncada');
}

function readLiteralString(tokenizer: CmapTokenizer, start: number): CmapTokenKind {
  const { bytes, token } = tokenizer;
  let position = start + 1;
  let depth = 1;
  const values: number[] = [];
  while (position < bytes.length) {
    const byte = bytes[position];
    position += 1;
    if (byte === undefined) break;
    if (byte === BACKSLASH) {
      const escaped = bytes[position];
      if (escaped === undefined) break;
      position += 1;
      if (escaped === 0x0d) {
        if (bytes[position] === 0x0a) position += 1;
        continue;
      }
      if (escaped === 0x0a) continue;
      const simple = simpleEscape(escaped);
      if (simple >= 0) {
        values.push(simple);
      } else if (escaped >= 0x30 && escaped <= 0x37) {
        let value = escaped - 0x30;
        for (let count = 1; count < 3; count++) {
          const next = bytes[position];
          if (next === undefined || next < 0x30 || next > 0x37) break;
          value = value * OCTAL_BASE + (next - 0x30);
          position += 1;
        }
        values.push(value & 0xff);
      } else {
        values.push(escaped);
      }
      if (values.length > MAX_CMAP_TOKEN_BYTES) {
        return setError(tokenizer, 'Cadena literal CMap demasiado larga');
      }
      continue;
    }
    if (byte === PAREN_OPEN) {
      depth += 1;
    } else if (byte === PAREN_CLOSE) {
      depth -= 1;
      if (depth === 0) {
        tokenizer.position = position;
        token.kind = 'string';
        token.text = '';
        token.bytes = Uint8Array.from(values);
        token.number = 0;
        return 'string';
      }
    }
    values.push(byte);
    if (values.length > MAX_CMAP_TOKEN_BYTES) {
      return setError(tokenizer, 'Cadena literal CMap demasiado larga');
    }
  }
  return setError(tokenizer, 'Cadena literal CMap truncada');
}

function simpleEscape(byte: number): number {
  switch (byte) {
    case 0x6e:
      return 0x0a;
    case 0x72:
      return 0x0d;
    case 0x74:
      return 0x09;
    case 0x62:
      return 0x08;
    case 0x66:
      return 0x0c;
    case PAREN_OPEN:
    case PAREN_CLOSE:
    case BACKSLASH:
      return byte;
    default:
      return -1;
  }
}

function readName(tokenizer: CmapTokenizer, start: number): CmapTokenKind {
  const { bytes, token } = tokenizer;
  let position = start + 1;
  let text = '';
  while (position < bytes.length) {
    const byte = bytes[position];
    if (byte === undefined || WHITESPACE[byte] === 1 || DELIMITER[byte] === 1) break;
    if (byte === HASH) {
      const high = bytes[position + 1];
      const low = bytes[position + 2];
      if (high === undefined || low === undefined) {
        return setError(tokenizer, 'Nombre CMap con escape # truncado');
      }
      const highValue = hexValue(high);
      const lowValue = hexValue(low);
      if (highValue < 0 || lowValue < 0) {
        return setError(tokenizer, 'Nombre CMap con escape # inválido');
      }
      text += String.fromCharCode(highValue * HEX_BASE + lowValue);
      position += 3;
    } else {
      text += String.fromCharCode(byte);
      position += 1;
    }
    if (text.length > MAX_CMAP_NAME_LENGTH) {
      return setError(tokenizer, 'Nombre CMap demasiado largo');
    }
  }
  tokenizer.position = position;
  token.kind = 'name';
  token.text = text;
  token.bytes = new Uint8Array(0);
  token.number = 0;
  return 'name';
}

function readRegular(tokenizer: CmapTokenizer, start: number): CmapTokenKind {
  const { bytes, token } = tokenizer;
  let position = start;
  while (position < bytes.length) {
    const byte = bytes[position];
    if (byte === undefined || WHITESPACE[byte] === 1 || DELIMITER[byte] === 1) break;
    position += 1;
  }
  const text = asciiSlice(bytes, start, position);
  tokenizer.position = position;
  if (text.length > 0 && text.length <= MAX_NUMBER_LENGTH && NUMBER_PATTERN.test(text)) {
    const value = Number(text);
    if (Number.isFinite(value)) {
      token.kind = 'number';
      token.text = text;
      token.bytes = new Uint8Array(0);
      token.number = value;
      return 'number';
    }
  }
  token.kind = 'word';
  token.text = text;
  token.bytes = new Uint8Array(0);
  token.number = 0;
  return 'word';
}

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  let text = '';
  for (let offset = start; offset < end; offset++) {
    text += String.fromCharCode(bytes[offset] ?? 0);
  }
  return text;
}

export function nextCmapToken(tokenizer: CmapTokenizer): CmapTokenKind {
  skipTrivia(tokenizer);
  const { bytes, token } = tokenizer;
  const start = tokenizer.position;
  const byte = bytes[start];
  if (byte === undefined) {
    token.kind = 'end';
    token.text = '';
    token.bytes = new Uint8Array(0);
    token.number = 0;
    return 'end';
  }
  if (byte === SLASH) return readName(tokenizer, start);
  if (byte === PAREN_OPEN) return readLiteralString(tokenizer, start);
  if (byte === LESS_THAN) {
    if (bytes[start + 1] === LESS_THAN) {
      tokenizer.position = start + 2;
      token.kind = 'dict-open';
      token.text = '';
      token.bytes = new Uint8Array(0);
      token.number = 0;
      return 'dict-open';
    }
    return readHexString(tokenizer, start);
  }
  if (byte === GREATER_THAN) {
    if (bytes[start + 1] === GREATER_THAN) {
      tokenizer.position = start + 2;
      token.kind = 'dict-close';
      token.text = '';
      token.bytes = new Uint8Array(0);
      token.number = 0;
      return 'dict-close';
    }
    tokenizer.position = start + 1;
    return setError(tokenizer, 'Cierre de diccionario incompleto en CMap');
  }
  if (byte === ARRAY_OPEN || byte === ARRAY_CLOSE) {
    tokenizer.position = start + 1;
    const kind = byte === ARRAY_OPEN ? 'array-open' : 'array-close';
    token.kind = kind;
    token.text = '';
    token.bytes = new Uint8Array(0);
    token.number = 0;
    return kind;
  }
  if (byte === BRACE_OPEN || byte === BRACE_CLOSE) {
    tokenizer.position = start + 1;
    token.kind = 'word';
    token.text = String.fromCharCode(byte);
    token.bytes = new Uint8Array(0);
    token.number = 0;
    return 'word';
  }
  if (byte === PAREN_CLOSE) {
    tokenizer.position = start + 1;
    return setError(tokenizer, 'Paréntesis de cierre inesperado en CMap');
  }
  if (WHITESPACE[byte] === 1 || byte === PERCENT) {
    return setError(tokenizer, 'Byte inesperado en CMap');
  }
  return readRegular(tokenizer, start);
}

export function bytesToBigEndian(bytes: Uint8Array, maxLength = 4): number | undefined {
  if (bytes.length === 0 || bytes.length > maxLength) return undefined;
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value;
}
