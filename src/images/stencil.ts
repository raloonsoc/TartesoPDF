import { ImageError } from './image-error.ts';
import { MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS } from './image-limits.ts';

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
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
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
          const start = rowIndex * rowBytes;
          const available = Math.min(width, Math.max(0, data.length - start) * BITS_PER_BYTE);
          for (let x = 0; x < available; x++) {
            const byte = data[start + Math.floor(x / BITS_PER_BYTE)] ?? 0;
            const bit = (byte & (HIGH_BIT >> (x % BITS_PER_BYTE))) === 0 ? 0 : 1;
            if (bit === paintedBit) row[x] = PAINTED;
          }
          rowIndex += 1;
          return { done: false, value: row };
        },
      };
    },
  };
}
