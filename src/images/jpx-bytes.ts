import { JpxDataError } from './jpx-budget.ts';

export type ByteCursor = {
  readonly data: Uint8Array;
  position: number;
};

export function cursorOf(data: Uint8Array): ByteCursor {
  return { data, position: 0 };
}

export function bytesLeft(cursor: ByteCursor): number {
  return cursor.data.length - cursor.position;
}

export function readUint(cursor: ByteCursor, length: number): number {
  if (bytesLeft(cursor) < length) throw new JpxDataError('JPX: datos truncados');
  let value = 0;
  for (let index = 0; index < length; index++) {
    value = value * 256 + (cursor.data[cursor.position++] ?? 0);
  }
  return value;
}

export function takeBytes(cursor: ByteCursor, length: number): Uint8Array {
  if (length < 0 || bytesLeft(cursor) < length) throw new JpxDataError('JPX: datos truncados');
  const bytes = cursor.data.subarray(cursor.position, cursor.position + length);
  cursor.position += length;
  return bytes;
}

export function joinBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const first = chunks[0];
  if (chunks.length === 1 && first !== undefined) return first;
  let length = 0;
  for (const chunk of chunks) length += chunk.length;
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}
