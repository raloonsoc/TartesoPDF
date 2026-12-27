import { filterDamage } from './filter-error.ts';
import { OutputBuffer } from './output-buffer.ts';
import { isFilterWhitespace } from './whitespace.ts';

const END_OF_DATA = 0x3e;

export function decodeAsciiHex(data: Uint8Array, maxOutputBytes: number): Uint8Array {
  const output = new OutputBuffer('ASCIIHex', maxOutputBytes, data.length >> 1);
  let high = -1;
  for (const byte of data) {
    if (byte === END_OF_DATA) break;
    if (isFilterWhitespace(byte)) continue;
    const digit = hexValue(byte);
    if (digit === undefined) {
      throw filterDamage(`El byte ${byte} no es un dígito de ASCIIHex`, output.finish());
    }
    if (high < 0) {
      high = digit;
      continue;
    }
    output.push((high << 4) | digit);
    high = -1;
  }
  if (high >= 0) output.push(high << 4);
  return output.finish();
}

export function asciiHexEnd(data: Uint8Array): number | undefined {
  const marker = data.indexOf(END_OF_DATA);
  return marker < 0 ? undefined : marker + 1;
}

function hexValue(byte: number): number | undefined {
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
  const letter = byte | 0x20;
  if (letter >= 0x61 && letter <= 0x66) return letter - 0x61 + 10;
  return undefined;
}
