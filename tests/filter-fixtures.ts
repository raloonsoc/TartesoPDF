const CLEAR = 256;
const END_OF_DATA = 257;
const FIRST_FREE = 258;
const TABLE_SIZE = 4096;

type LzwOptions = {
  readonly earlyChange?: 0 | 1;
  readonly clearWhenFull?: boolean;
  readonly endOfData?: boolean;
};

export function encodeLzw(data: Uint8Array, options: LzwOptions = {}): Uint8Array {
  const { earlyChange = 1, clearWhenFull = true, endOfData = true } = options;
  const output: number[] = [];
  const table = new Map<string, number>();
  let next = FIRST_FREE;
  let decoderNext = FIRST_FREE;
  let width = 9;
  let afterClear = true;
  let buffer = 0;
  let bits = 0;

  const write = (code: number) => {
    buffer = ((buffer << width) | code) & 0xfffff;
    bits += width;
    while (bits >= 8) {
      bits -= 8;
      output.push((buffer >> bits) & 0xff);
    }
  };
  const clear = () => {
    write(CLEAR);
    table.clear();
    next = FIRST_FREE;
    decoderNext = FIRST_FREE;
    width = 9;
    afterClear = true;
  };
  const emit = (code: number) => {
    write(code);
    if (afterClear) {
      afterClear = false;
      return;
    }
    if (decoderNext < TABLE_SIZE) decoderNext += 1;
    if (width < 12 && decoderNext + earlyChange >= 1 << width) width += 1;
  };

  clear();
  let sequence = '';
  let code = -1;
  for (const byte of data) {
    const candidate = `${sequence},${byte}`;
    const found = sequence === '' ? byte : table.get(candidate);
    if (found !== undefined) {
      sequence = candidate;
      code = found;
      continue;
    }
    emit(code);
    if (next < TABLE_SIZE) table.set(candidate, next++);
    if (clearWhenFull && next >= TABLE_SIZE - 2) clear();
    sequence = `,${byte}`;
    code = byte;
  }
  if (code >= 0) emit(code);
  if (endOfData) write(END_OF_DATA);
  if (bits > 0) output.push((buffer << (8 - bits)) & 0xff);
  return Uint8Array.from(output);
}

export function encodeAscii85(data: Uint8Array): Uint8Array {
  let text = '';
  for (let start = 0; start < data.length; start += 4) {
    const length = Math.min(4, data.length - start);
    let value = 0;
    for (let index = 0; index < 4; index++) value = value * 256 + (data[start + index] ?? 0);
    let group = '';
    for (let index = 0; index < 5; index++) {
      group = String.fromCharCode(33 + (value % 85)) + group;
      value = Math.floor(value / 85);
    }
    text += group.slice(0, length + 1);
  }
  return new TextEncoder().encode(`${text}~>`);
}
