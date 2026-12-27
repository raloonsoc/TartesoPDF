import { ImageError } from './image-error.ts';
import { MAX_BITMAP_PIXELS, MAX_BITMAP_WIDTH, MAX_IMAGE_DIMENSION } from './image-limits.ts';

export type Bitmap = {
  readonly width: number;
  readonly height: number;
  readonly stride: number;
  readonly data: Uint8Array;
};

export type CombinationOperator = 'or' | 'and' | 'xor' | 'xnor' | 'replace';

export function createBitmap(
  width: number,
  height: number,
  value: 0 | 1 = 0,
  maxPixels = MAX_BITMAP_PIXELS,
): Bitmap {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0) {
    throw new ImageError(`Dimensiones de mapa de bits no válidas: ${width} × ${height}`);
  }
  if (width > MAX_BITMAP_WIDTH || height > MAX_IMAGE_DIMENSION) {
    throw new ImageError(`Mapa de bits demasiado grande: ${width} × ${height}`);
  }
  if (width * height > maxPixels) {
    throw new ImageError(`Mapa de bits demasiado grande: ${width} × ${height}`);
  }
  const stride = Math.ceil(width / 8);
  const data = new Uint8Array(stride * height);
  if (value === 1) data.fill(0xff);
  return { width, height, stride, data };
}

export function getPixel(bitmap: Bitmap, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= bitmap.width || y >= bitmap.height) return 0;
  return ((bitmap.data[y * bitmap.stride + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
}

export function setPixel(bitmap: Bitmap, x: number, y: number): void {
  const index = y * bitmap.stride + (x >> 3);
  bitmap.data[index] = (bitmap.data[index] ?? 0) | (0x80 >> (x & 7));
}

export function fillSpan(data: Uint8Array, rowStart: number, from: number, to: number): void {
  if (to <= from) return;
  const first = from >> 3;
  const last = (to - 1) >> 3;
  const head = 0xff >> (from & 7);
  const tail = (0xff << (7 - ((to - 1) & 7))) & 0xff;
  if (first === last) {
    data[rowStart + first] = (data[rowStart + first] ?? 0) | (head & tail);
    return;
  }
  data[rowStart + first] = (data[rowStart + first] ?? 0) | head;
  data.fill(0xff, rowStart + first + 1, rowStart + last);
  data[rowStart + last] = (data[rowStart + last] ?? 0) | tail;
}

export function combineBitmap(
  target: Bitmap,
  source: Bitmap,
  left: number,
  top: number,
  operator: CombinationOperator,
): void {
  const startX = Math.max(0, left);
  const endX = Math.min(target.width, left + source.width);
  const startY = Math.max(0, top);
  const endY = Math.min(target.height, top + source.height);
  if (endX <= startX || endY <= startY) return;
  const firstByte = startX >> 3;
  const lastByte = (endX - 1) >> 3;
  const head = 0xff >> (startX & 7);
  const tail = (0xff << (7 - ((endX - 1) & 7))) & 0xff;
  const shift = -left & 7;
  const output = target.data;
  const input = source.data;
  for (let y = startY; y < endY; y++) {
    const sourceRow = (y - top) * source.stride;
    const targetRow = y * target.stride;
    for (let index = firstByte; index <= lastByte; index++) {
      const sourceIndex = (index * 8 - left) >> 3;
      const high = sourceIndex < 0 ? 0 : (input[sourceRow + sourceIndex] ?? 0);
      const low =
        shift === 0 || sourceIndex + 1 >= source.stride
          ? 0
          : (input[sourceRow + sourceIndex + 1] ?? 0);
      const value = ((high << shift) | (low >> (8 - shift))) & 0xff;
      let mask = index === firstByte ? head : 0xff;
      if (index === lastByte) mask &= tail;
      const offset = targetRow + index;
      const current = output[offset] ?? 0;
      let result: number;
      if (operator === 'or') result = current | value;
      else if (operator === 'and') result = current & value;
      else if (operator === 'xor') result = current ^ value;
      else if (operator === 'xnor') result = ~(current ^ value);
      else result = value;
      output[offset] = (current & ~mask) | (result & mask);
    }
  }
}
