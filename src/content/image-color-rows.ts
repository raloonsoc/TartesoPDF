import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import { type ColorSpace, toChannel, writeRgb } from './color-space.ts';
import type { ImageMaskSet } from './image-mask.ts';

const MAX_SAMPLE = 255;
const RGB_CHANNELS = 3;
const RGBA_CHANNELS = 4;
const BYTE_VALUES = 256;
const MAX_PACKED_COMPONENTS = 4;
const CACHE_BITS = 12;
const CACHE_SIZE = 1 << CACHE_BITS;
const HASH_FACTOR = 0x9e3779b1;

type PixelColors = {
  readonly table: Uint8Array;
  find(row: Uint8Array, start: number): number;
};

type Converter = {
  readonly space: ColorSpace;
  readonly decode: Float64Array;
  readonly values: Float64Array;
  readonly rgb: Float64Array;
};

export function createConvertedRows(
  width: number,
  space: ColorSpace,
  decode: readonly number[],
  rows: Iterator<Uint8Array>,
  masks: ImageMaskSet | undefined,
): Iterator<Uint8Array> {
  const converter: Converter = {
    space,
    decode: Float64Array.from(decode),
    values: new Float64Array(space.components),
    rgb: new Float64Array(3),
  };
  const colors = createPixelColors(converter);
  const alphaRows = masks?.rows();
  const matte = masks?.matte;
  const channels = masks === undefined && space.kind !== 'none' ? RGB_CHANNELS : RGBA_CHANNELS;
  return {
    next(): IteratorResult<Uint8Array> {
      const next = rows.next();
      if (next.done) return { done: true, value: undefined };
      const row = next.value;
      if (row.length < width * space.components) {
        throw new ImageError('Una fila de imagen tiene menos componentes de los declarados');
      }
      const alphaRow = alphaRows === undefined ? undefined : readAlphaRow(alphaRows, width);
      const output = new Uint8Array(width * channels);
      if (space.kind === 'none') return { done: false, value: output };
      for (let x = 0; x < width; x++) {
        const source = x * space.components;
        const destination = x * channels;
        if (alphaRow === undefined) {
          const color = colors.find(row, source);
          output[destination] = colors.table[color] ?? 0;
          output[destination + 1] = colors.table[color + 1] ?? 0;
          output[destination + 2] = colors.table[color + 2] ?? 0;
          continue;
        }
        const alphaByte = alphaRow[x] ?? 0;
        const alpha = alphaByte / MAX_SAMPLE;
        output[destination + 3] = alphaByte;
        if (matte !== undefined) {
          if (alpha <= 0) continue;
          convertMatted(converter, row, source, matte, alpha);
          for (let channel = 0; channel < RGB_CHANNELS; channel++) {
            output[destination + channel] = toChannel((converter.rgb[channel] ?? 0) * alpha);
          }
          continue;
        }
        const color = colors.find(row, source);
        for (let channel = 0; channel < RGB_CHANNELS; channel++) {
          output[destination + channel] = Math.round((colors.table[color + channel] ?? 0) * alpha);
        }
      }
      return { done: false, value: output };
    },
  };
}

function readAlphaRow(rows: Iterator<Uint8Array>, width: number): Uint8Array {
  const next = rows.next();
  if (next.done === true) throw new PdfError('La máscara de imagen termina antes que la imagen');
  if (next.value.length < width) {
    throw new ImageError('Una fila de máscara tiene menos píxeles de los declarados');
  }
  return next.value;
}

function decodePixel(converter: Converter, row: Uint8Array, start: number): void {
  const { decode, values } = converter;
  for (let index = 0; index < values.length; index++) {
    const low = decode[2 * index] ?? 0;
    const high = decode[2 * index + 1] ?? 1;
    values[index] = low + ((row[start + index] ?? 0) / MAX_SAMPLE) * (high - low);
  }
}

function convertMatted(
  converter: Converter,
  row: Uint8Array,
  start: number,
  matte: readonly number[],
  alpha: number,
): void {
  decodePixel(converter, row, start);
  const { space, values, rgb } = converter;
  if (space.kind !== 'indexed') {
    removeMatte(values, values, matte, alpha);
    writeRgb(space, values, rgb);
    return;
  }
  const hival = space.ranges[1] ?? 0;
  const entry = Math.min(hival, Math.max(0, Math.round(values[0] ?? 0)));
  const base = new Float64Array(space.base.components);
  removeMatte(space.table.subarray(entry * base.length), base, matte, alpha);
  writeRgb(space.base, base, rgb);
}

function removeMatte(
  stored: Float64Array,
  out: Float64Array,
  matte: readonly number[],
  alpha: number,
): void {
  for (let index = 0; index < out.length; index++) {
    const background = matte[index] ?? 0;
    out[index] = background + ((stored[index] ?? 0) - background) / alpha;
  }
}

function createPixelColors(converter: Converter): PixelColors {
  const components = converter.space.components;
  if (components === 1) return createByteColors(converter);
  if (components <= MAX_PACKED_COMPONENTS) return createHashedColors(converter);
  return createRepeatedColors(converter);
}

function storeColor(
  converter: Converter,
  row: Uint8Array,
  start: number,
  table: Uint8Array,
  offset: number,
): void {
  decodePixel(converter, row, start);
  writeRgb(converter.space, converter.values, converter.rgb);
  table[offset] = toChannel(converter.rgb[0] ?? 0);
  table[offset + 1] = toChannel(converter.rgb[1] ?? 0);
  table[offset + 2] = toChannel(converter.rgb[2] ?? 0);
}

function createByteColors(converter: Converter): PixelColors {
  const table = new Uint8Array(BYTE_VALUES * RGB_CHANNELS);
  const known = new Uint8Array(BYTE_VALUES);
  return {
    table,
    find(row, start) {
      const sample = row[start] ?? 0;
      const offset = sample * RGB_CHANNELS;
      if (known[sample] === 0) {
        storeColor(converter, row, start, table, offset);
        known[sample] = 1;
      }
      return offset;
    },
  };
}

function createHashedColors(converter: Converter): PixelColors {
  const table = new Uint8Array(CACHE_SIZE * RGB_CHANNELS);
  const known = new Uint8Array(CACHE_SIZE);
  const keys = new Uint32Array(CACHE_SIZE);
  const components = converter.space.components;
  return {
    table,
    find(row, start) {
      let key = 0;
      for (let index = 0; index < components; index++) {
        key = ((key << 8) | (row[start + index] ?? 0)) >>> 0;
      }
      const slot = Math.imul(key, HASH_FACTOR) >>> (32 - CACHE_BITS);
      const offset = slot * RGB_CHANNELS;
      if (known[slot] === 0 || keys[slot] !== key) {
        storeColor(converter, row, start, table, offset);
        known[slot] = 1;
        keys[slot] = key;
      }
      return offset;
    },
  };
}

function createRepeatedColors(converter: Converter): PixelColors {
  const table = new Uint8Array(RGB_CHANNELS);
  const last = new Uint8Array(converter.space.components);
  let filled = false;
  return {
    table,
    find(row, start) {
      let same = filled;
      for (let index = 0; index < last.length; index++) {
        const sample = row[start + index] ?? 0;
        if (last[index] !== sample) same = false;
        last[index] = sample;
      }
      if (!same) storeColor(converter, row, start, table, 0);
      filled = true;
      return 0;
    },
  };
}
