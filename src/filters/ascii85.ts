import { filterDamage } from './filter-error.ts';
import { OutputBuffer } from './output-buffer.ts';
import { isFilterWhitespace } from './whitespace.ts';

const FIRST_DIGIT = 0x21;
const LAST_DIGIT = 0x75;
const ZERO_GROUP = 0x7a;
const TILDE = 0x7e;
const END_MARKER = 0x3e;
const BASE = 85;
const GROUP_DIGITS = 5;
const GROUP_BYTES = 4;
const MAX_WORD = 0xffffffff;

export function decodeAscii85(data: Uint8Array, maxOutputBytes: number): Uint8Array {
  const output = new OutputBuffer('ASCII85', maxOutputBytes, data.length);
  let word = 0;
  let digits = 0;
  for (let position = 0; position < data.length; position++) {
    const byte = data[position] ?? 0;
    if (isFilterWhitespace(byte)) continue;
    if (byte === TILDE) {
      const marker = skipWhitespace(data, position + 1);
      if (marker < data.length && data[marker] !== END_MARKER) {
        throw filterDamage('Hay una ~ suelta en ASCII85', output.finish());
      }
      break;
    }
    if (byte === ZERO_GROUP && digits === 0) {
      output.pushWord(0, GROUP_BYTES);
      continue;
    }
    if (byte < FIRST_DIGIT || byte > LAST_DIGIT) {
      throw filterDamage(`El byte ${byte} no es válido en ASCII85`, output.finish());
    }
    word = word * BASE + (byte - FIRST_DIGIT);
    digits += 1;
    if (digits < GROUP_DIGITS) continue;
    pushGroup(output, word, GROUP_BYTES);
    word = 0;
    digits = 0;
  }
  if (digits === 1) {
    throw filterDamage('ASCII85 termina con un grupo de un solo carácter', output.finish());
  }
  if (digits > 1) {
    for (let index = digits; index < GROUP_DIGITS; index++) word = word * BASE + BASE - 1;
    pushGroup(output, word, digits - 1);
  }
  return output.finish();
}

export function ascii85End(data: Uint8Array): number | undefined {
  const tilde = data.indexOf(TILDE);
  if (tilde < 0) return undefined;
  const marker = skipWhitespace(data, tilde + 1);
  return data[marker] === END_MARKER ? marker + 1 : undefined;
}

function pushGroup(output: OutputBuffer, word: number, count: number): void {
  if (word > MAX_WORD) {
    throw filterDamage('Un grupo de ASCII85 no cabe en 32 bits', output.finish());
  }
  output.pushWord(word, count);
}

function skipWhitespace(data: Uint8Array, start: number): number {
  let position = start;
  while (position < data.length && isFilterWhitespace(data[position] ?? 0)) position++;
  return position;
}
