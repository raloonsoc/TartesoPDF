import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import { CHANNEL_MAX, type ColorSpace, toChannel, writeRgb } from './color-space.ts';
import { type ColorKey, matchesColorKey } from './image-color-key.ts';
import type { ImageMaskSet } from './image-mask.ts';
import { createProfileRows, type ProfileSamples } from './profile-transform.ts';

const RGB_CHANNELS = 3;
const RGBA_CHANNELS = 4;
const BYTE_MASK = 0xff;
const SAMPLE_MASK = 0xffff;
const CACHE_BITS = 12;
const CACHE_SIZE = 1 << CACHE_BITS;
const PALETTE_SIZE = 256;
const UNKNOWN_COLOR = -1;
const HASH_FACTOR = 0x9e3779b1;
const UNKNOWN_COST = { pixelCount: Number.POSITIVE_INFINITY, chargeWork: () => {} };

type Samples = Uint8Array | Uint16Array;

type Converter = {
  readonly space: ColorSpace;
  readonly decode: Float64Array;
  readonly maxSample: number;
  readonly matte: readonly number[] | undefined;
  readonly values: Float64Array;
  readonly base: Float64Array;
  readonly rgb: Float64Array;
};

type ColorCache = {
  readonly table: Uint8Array;
  find(row: Samples, start: number, alphaByte: number): number;
};

export function createConvertedRows(
  width: number,
  space: ColorSpace,
  decode: readonly number[],
  rows: Iterator<Samples>,
  masks: ImageMaskSet | undefined,
  maxSample: number = CHANNEL_MAX,
  colorKey?: ColorKey,
  cost: Pick<ProfileSamples, 'pixelCount' | 'chargeWork'> = UNKNOWN_COST,
): Iterator<Uint8Array> {
  const table = Float64Array.from(decode);
  const profile =
    space.kind === 'profile' && masks?.matte === undefined
      ? createProfileRows(space.profile, space.ranges, table, { ...cost, maxSample })
      : undefined;
  const colors =
    profile ?? createColorCache(createConverter(space, table, maxSample, masks?.matte));
  const alphaRows = masks?.rows();
  const matted = masks?.matte !== undefined;
  const opaque = masks === undefined && colorKey === undefined && space.kind !== 'none';
  const palette = new Int32Array(PALETTE_SIZE).fill(UNKNOWN_COLOR);
  const channels = opaque ? RGB_CHANNELS : RGBA_CHANNELS;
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
      if (profile !== undefined && opaque) {
        profile.convert(row, output, width);
        return { done: false, value: output };
      }
      if (opaque && space.components === 1 && row instanceof Uint8Array) {
        writePaletteRow(row, output, width, palette, colors);
      } else if (opaque) writeOpaqueRow(row, output, width, space.components, colors);
      else writeMaskedRow(row, output, width, space.components, colors, alphaRow, matted, colorKey);
      return { done: false, value: output };
    },
  };
}

function writePaletteRow(
  row: Uint8Array,
  output: Uint8Array,
  width: number,
  palette: Int32Array,
  colors: ColorCache,
): void {
  let destination = 0;
  for (let x = 0; x < width; x++) {
    const sample = row[x] ?? 0;
    let color = palette[sample] ?? UNKNOWN_COLOR;
    if (color === UNKNOWN_COLOR) {
      const { table } = colors;
      const entry = colors.find(row, x, CHANNEL_MAX);
      color =
        ((table[entry] ?? 0) << 16) | ((table[entry + 1] ?? 0) << 8) | (table[entry + 2] ?? 0);
      palette[sample] = color;
    }
    output[destination] = color >> 16;
    output[destination + 1] = color >> 8;
    output[destination + 2] = color;
    destination += RGB_CHANNELS;
  }
}

function writeOpaqueRow(
  row: Samples,
  output: Uint8Array,
  width: number,
  components: number,
  colors: ColorCache,
): void {
  const { table } = colors;
  for (let x = 0; x < width; x++) {
    const color = colors.find(row, x * components, CHANNEL_MAX);
    const destination = x * RGB_CHANNELS;
    output[destination] = table[color] ?? 0;
    output[destination + 1] = table[color + 1] ?? 0;
    output[destination + 2] = table[color + 2] ?? 0;
  }
}

function writeMaskedRow(
  row: Samples,
  output: Uint8Array,
  width: number,
  components: number,
  colors: ColorCache,
  alphaRow: Uint8Array | undefined,
  matted: boolean,
  colorKey: ColorKey | undefined,
): void {
  const { table } = colors;
  for (let x = 0; x < width; x++) {
    if (colorKey !== undefined && matchesColorKey(colorKey, row, x * components)) continue;
    const destination = x * RGBA_CHANNELS;
    const alphaByte = alphaRow === undefined ? CHANNEL_MAX : (alphaRow[x] ?? 0) & BYTE_MASK;
    output[destination + 3] = alphaByte;
    if (matted && alphaByte === 0) continue;
    const color = colors.find(row, x * components, alphaByte);
    const scale = matted ? 1 : alphaByte / CHANNEL_MAX;
    output[destination] = Math.round((table[color] ?? 0) * scale);
    output[destination + 1] = Math.round((table[color + 1] ?? 0) * scale);
    output[destination + 2] = Math.round((table[color + 2] ?? 0) * scale);
  }
}

function readAlphaRow(rows: Iterator<Uint8Array>, width: number): Uint8Array {
  const next = rows.next();
  if (next.done === true) throw new PdfError('La máscara de imagen termina antes que la imagen');
  if (next.value.length < width) {
    throw new ImageError('Una fila de máscara tiene menos píxeles de los declarados');
  }
  return next.value;
}

function createConverter(
  space: ColorSpace,
  decode: Float64Array,
  maxSample: number,
  matte: readonly number[] | undefined,
): Converter {
  return {
    space,
    decode,
    maxSample,
    matte,
    values: new Float64Array(space.components),
    base: new Float64Array(space.kind === 'indexed' ? space.base.components : 0),
    rgb: new Float64Array(3),
  };
}

function createColorCache(converter: Converter): ColorCache {
  const components = converter.space.components;
  const matted = converter.matte !== undefined;
  const stride = components + 1;
  const keys = new Uint16Array(CACHE_SIZE * stride);
  const known = new Uint8Array(CACHE_SIZE);
  const table = new Uint8Array(CACHE_SIZE * RGB_CHANNELS);
  return {
    table,
    find(row, start, alphaByte) {
      const alphaKey = matted ? alphaByte : 0;
      let hash = alphaKey;
      for (let index = 0; index < components; index++) {
        hash = Math.imul(hash ^ ((row[start + index] ?? 0) & SAMPLE_MASK), HASH_FACTOR);
      }
      const slot =
        components === 1 && !matted
          ? (row[start] ?? 0) & (CACHE_SIZE - 1)
          : hash >>> (32 - CACHE_BITS);
      const key = slot * stride;
      let hit = known[slot] === 1 && keys[key + components] === alphaKey;
      for (let index = 0; hit && index < components; index++) {
        hit = keys[key + index] === ((row[start + index] ?? 0) & SAMPLE_MASK);
      }
      const offset = slot * RGB_CHANNELS;
      if (hit) return offset;
      for (let index = 0; index < components; index++) keys[key + index] = row[start + index] ?? 0;
      keys[key + components] = alphaKey;
      known[slot] = 1;
      convertColor(converter, row, start, alphaByte);
      const scale = matted ? alphaByte / CHANNEL_MAX : 1;
      for (let channel = 0; channel < RGB_CHANNELS; channel++) {
        table[offset + channel] = toChannel((converter.rgb[channel] ?? 0) * scale);
      }
      return offset;
    },
  };
}

function convertColor(converter: Converter, row: Samples, start: number, alphaByte: number): void {
  const { space, decode, maxSample, matte, values, base, rgb } = converter;
  for (let index = 0; index < values.length; index++) {
    const low = decode[2 * index] ?? 0;
    const high = decode[2 * index + 1] ?? 1;
    values[index] = low + ((row[start + index] ?? 0) / maxSample) * (high - low);
  }
  if (matte === undefined) {
    writeRgb(space, values, rgb);
    return;
  }
  const alpha = alphaByte / CHANNEL_MAX;
  if (space.kind !== 'indexed') {
    removeMatte(values, 0, values, matte, alpha);
    writeRgb(space, values, rgb);
    return;
  }
  const hival = space.ranges[1] ?? 0;
  const entry = Math.min(hival, Math.max(0, Math.round(values[0] ?? 0)));
  removeMatte(space.table, entry * base.length, base, matte, alpha);
  writeRgb(space.base, base, rgb);
}

function removeMatte(
  stored: Float64Array,
  start: number,
  out: Float64Array,
  matte: readonly number[],
  alpha: number,
): void {
  for (let index = 0; index < out.length; index++) {
    const background = matte[index] ?? 0;
    out[index] = background + ((stored[start + index] ?? 0) - background) / alpha;
  }
}
