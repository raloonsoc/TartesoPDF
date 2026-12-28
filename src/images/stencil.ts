import { ImageError } from './image-error.ts';
import { MAX_DECLARED_IMAGE_DIMENSION, MAX_IMAGE_PIXELS } from './image-limits.ts';

const BITS_PER_BYTE = 8;
const HIGH_BIT = 0x80;
const PAINTED = 255;

export type StencilImage = {
  rows(): Iterator<Uint8Array>;
};

export function unpackStencil(
  data: Uint8Array,
  width: number,
  height: number,
  paintedBit: 0 | 1,
): StencilImage {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_DECLARED_IMAGE_DIMENSION ||
    height > MAX_DECLARED_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new ImageError(`Dimensiones de máscara no válidas: ${width} × ${height}`);
  }
  const rowBytes = Math.ceil(width / BITS_PER_BYTE);
  return {
    rows() {
      let rowIndex = 0;
      return {
        next(): IteratorResult<Uint8Array> {
          if (rowIndex >= height) return { done: true, value: undefined };
          const row = new Uint8Array(width);
          const start = Math.min(data.length, rowIndex * rowBytes);
          unpackStencilRow(data.subarray(start, start + rowBytes), paintedBit, row);
          rowIndex += 1;
          return { done: false, value: row };
        },
      };
    },
  };
}

export function unpackStencilRow(data: Uint8Array, paintedBit: 0 | 1, row: Uint8Array): void {
  const available = Math.min(row.length, data.length * BITS_PER_BYTE);
  const flip = paintedBit === 1 ? 0 : 0xff;
  for (let x = 0; x < available; x += BITS_PER_BYTE) {
    const byte = (data[x >> 3] ?? 0) ^ flip;
    const end = Math.min(BITS_PER_BYTE, available - x);
    for (let bit = 0; bit < end; bit++) {
      row[x + bit] = (byte & (HIGH_BIT >> bit)) === 0 ? 0 : PAINTED;
    }
  }
  row.fill(0, available);
}
