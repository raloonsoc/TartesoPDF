import type { ByteSource } from './predictor-rows.ts';
import { isFilterWhitespace } from './whitespace.ts';

const INPUT_BYTES = 64 * 1024;
const FIRST_DIGIT = 0x21;
const LAST_DIGIT = 0x75;
const ZERO_GROUP = 0x7a;
const TILDE = 0x7e;
const END_MARKER = 0x3e;
const BASE = 85;
const GROUP_DIGITS = 5;
const GROUP_BYTES = 4;
const MAX_WORD = 0xffffffff;

export type TextChunks = ByteSource & {
  fault(): string | undefined;
};

type Sink = {
  emit(word: number, count: number): void;
  fail(message: string): void;
};

type Decoder = {
  push(byte: number): boolean;
  finish(): void;
};

export function createAscii85Chunks(input: ByteSource): TextChunks {
  return textChunks(input, ascii85Decoder);
}

export function createAsciiHexChunks(input: ByteSource): TextChunks {
  return textChunks(input, asciiHexDecoder);
}

function textChunks(input: ByteSource, createDecoder: (sink: Sink) => Decoder): TextChunks {
  const buffer = new Uint8Array(INPUT_BYTES);
  const pending = new Uint8Array(GROUP_BYTES);
  let at = 0;
  let filled = 0;
  let next = 0;
  let count = 0;
  let stopped = false;
  let fault: string | undefined;
  const decoder = createDecoder({
    emit(word, length) {
      for (let index = 0; index < length; index++) pending[index] = word >>> (24 - 8 * index);
      next = 0;
      count = length;
    },
    fail(message) {
      fault = message;
    },
  });
  return {
    fault: () => fault,
    read(target) {
      let written = 0;
      while (written < target.length) {
        if (next < count) {
          target[written++] = pending[next++] ?? 0;
          continue;
        }
        if (stopped) break;
        if (at === filled) {
          at = 0;
          filled = input.read(buffer);
          if (filled === 0) {
            decoder.finish();
            stopped = true;
          }
          continue;
        }
        stopped = !decoder.push(buffer[at++] ?? 0);
      }
      return written;
    },
  };
}

function ascii85Decoder({ emit, fail }: Sink): Decoder {
  let word = 0;
  let digits = 0;
  let closing = false;
  const finish = () => {
    if (digits === 1) fail('ASCII85 termina con un grupo de un solo carácter');
    if (digits < 2) return;
    for (let index = digits; index < GROUP_DIGITS; index++) word = word * BASE + BASE - 1;
    if (word > MAX_WORD) fail('Un grupo de ASCII85 no cabe en 32 bits');
    else emit(word, digits - 1);
    digits = 0;
  };
  return {
    finish,
    push(byte) {
      if (isFilterWhitespace(byte)) return true;
      if (closing) {
        if (byte === END_MARKER) finish();
        else fail('Hay una ~ suelta en ASCII85');
        return false;
      }
      if (byte === TILDE) {
        closing = true;
        return true;
      }
      if (byte === ZERO_GROUP && digits === 0) {
        emit(0, GROUP_BYTES);
        return true;
      }
      if (byte < FIRST_DIGIT || byte > LAST_DIGIT) {
        fail(`El byte ${byte} no es válido en ASCII85`);
        return false;
      }
      word = word * BASE + (byte - FIRST_DIGIT);
      digits += 1;
      if (digits < GROUP_DIGITS) return true;
      if (word > MAX_WORD) {
        fail('Un grupo de ASCII85 no cabe en 32 bits');
        return false;
      }
      emit(word, GROUP_BYTES);
      word = 0;
      digits = 0;
      return true;
    },
  };
}

function asciiHexDecoder({ emit, fail }: Sink): Decoder {
  let high = -1;
  const finish = () => {
    if (high >= 0) emit((high << 28) >>> 0, 1);
    high = -1;
  };
  return {
    finish,
    push(byte) {
      if (byte === END_MARKER) {
        finish();
        return false;
      }
      if (isFilterWhitespace(byte)) return true;
      const digit = Number.parseInt(String.fromCharCode(byte), 16);
      if (Number.isNaN(digit)) {
        fail(`El byte ${byte} no es un dígito de ASCIIHex`);
        return false;
      }
      if (high < 0) {
        high = digit;
        return true;
      }
      emit((((high << 4) | digit) << 24) >>> 0, 1);
      high = -1;
      return true;
    },
  };
}
