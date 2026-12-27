const MARKER = 0xff;
const START_OF_IMAGE = 0xd8;
const END_OF_IMAGE = 0xd9;
const START_OF_SCAN = 0xda;
const FIRST_RESTART = 0xd0;
const LAST_RESTART = 0xd7;
const TEMPORARY = 0x01;
const STUFFED_BYTE = 0x00;

export function jpegEnd(data: Uint8Array): number | undefined {
  if (data[0] !== MARKER || data[1] !== START_OF_IMAGE) return undefined;
  let position = 2;
  while (position + 1 < data.length) {
    if (data[position] !== MARKER) return undefined;
    const marker = data[position + 1] ?? STUFFED_BYTE;
    if (marker === MARKER) {
      position += 1;
      continue;
    }
    position += 2;
    if (marker === END_OF_IMAGE) return position;
    if (marker === TEMPORARY || isRestart(marker)) continue;
    const length = ((data[position] ?? 0) << 8) | (data[position + 1] ?? 0);
    if (length < 2) return undefined;
    position += length;
    if (marker === START_OF_SCAN) position = skipEntropyData(data, position);
  }
  return undefined;
}

function skipEntropyData(data: Uint8Array, start: number): number {
  let position = data.indexOf(MARKER, start);
  while (position >= 0) {
    const next = data[position + 1] ?? STUFFED_BYTE;
    if (next !== STUFFED_BYTE && next !== MARKER && !isRestart(next)) return position;
    position = data.indexOf(MARKER, position + 1);
  }
  return data.length;
}

function isRestart(marker: number): boolean {
  return marker >= FIRST_RESTART && marker <= LAST_RESTART;
}
