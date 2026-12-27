import { filterDamage } from './filter-error.ts';
import { OutputBuffer } from './output-buffer.ts';

const END_OF_DATA = 128;
const REPEAT_BASE = 257;

export function decodeRunLength(data: Uint8Array, maxOutputBytes: number): Uint8Array {
  const output = new OutputBuffer('RunLength', maxOutputBytes, data.length);
  let position = 0;
  while (position < data.length) {
    const length = data[position] ?? END_OF_DATA;
    if (length === END_OF_DATA) break;
    const next = position + runBytes(length);
    if (next > data.length) {
      if (length < END_OF_DATA) output.append(data.subarray(position + 1));
      throw filterDamage('El stream RunLength está truncado', output.finish());
    }
    if (length < END_OF_DATA) output.append(data.subarray(position + 1, next));
    else output.repeat(data[position + 1] ?? 0, REPEAT_BASE - length);
    position = next;
  }
  return output.finish();
}

export function runLengthEnd(data: Uint8Array): number | undefined {
  let position = 0;
  while (position < data.length) {
    const length = data[position] ?? END_OF_DATA;
    if (length === END_OF_DATA) return position + 1;
    position += runBytes(length);
  }
  return undefined;
}

function runBytes(length: number): number {
  return length < END_OF_DATA ? length + 2 : 2;
}
