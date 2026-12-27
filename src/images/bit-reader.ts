export type BitReader = {
  readonly data: Uint8Array;
  position: number;
};

export function createBitReader(data: Uint8Array): BitReader {
  return { data, position: 0 };
}

export function peekBits(reader: BitReader, count: number): number {
  const { data, position } = reader;
  const byte = Math.floor(position / 8);
  const window =
    (((data[byte] ?? 0) << 24) |
      ((data[byte + 1] ?? 0) << 16) |
      ((data[byte + 2] ?? 0) << 8) |
      (data[byte + 3] ?? 0)) >>>
    0;
  return ((window << (position % 8)) >>> 0) >>> (32 - count);
}

export function readBit(reader: BitReader): number {
  const bit =
    ((reader.data[Math.floor(reader.position / 8)] ?? 0) >> (7 - (reader.position % 8))) & 1;
  reader.position += 1;
  return bit;
}

export function readBits(reader: BitReader, count: number): number {
  let value = 0;
  let remaining = count;
  while (remaining > 0) {
    const step = Math.min(remaining, 16);
    value = value * (1 << step) + peekBits(reader, step);
    reader.position += step;
    remaining -= step;
  }
  return value;
}

export function alignToByte(reader: BitReader): void {
  reader.position = Math.ceil(reader.position / 8) * 8;
}

export function bitsLeft(reader: BitReader): number {
  return reader.data.length * 8 - reader.position;
}
