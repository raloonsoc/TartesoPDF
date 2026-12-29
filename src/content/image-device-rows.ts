import { ImageError } from '../images/image-error.ts';
import { writeCmykRgb, writeCmykRow } from './device-cmyk.ts';
import type { ComponentRows } from './image-component-rows.ts';
import type { ImageMaskSet } from './image-mask.ts';

const MAX_COMPONENT_VALUE = 255;
const HALF_PAIR = 0x0080_0080;
const PAIR_MASK = 0x00ff_00ff;
const GREEN_SHIFT = 8;
const BLUE_SHIFT = 16;
const ALPHA_SHIFT = 24;
const OPAQUE_WORD = 0xff << ALPHA_SHIFT;
const SCALE_BITS = 8;
const CHANNELS = 3;
const RGBA_CHANNELS = 4;
const CMYK_COMPONENTS = 4;
const converted = new Float64Array(CHANNELS);

export type DeviceKind = 'gray' | 'rgb' | 'cmyk';

export function createRgbRows(
  width: number,
  components: number,
  space: DeviceKind,
  rows: Iterator<Uint8Array>,
): Iterator<Uint8Array> {
  return {
    next(): IteratorResult<Uint8Array> {
      const next = rows.next();
      if (next.done) return { done: true, value: undefined };
      const row = next.value;
      if (row.length < width * components) {
        throw new ImageError('Una fila de imagen tiene menos componentes de los declarados');
      }
      if (space === 'rgb' && components === CHANNELS) {
        return { done: false, value: row.subarray(0, width * CHANNELS) };
      }
      const output = new Uint8Array(width * CHANNELS);
      writeColorRow(row, output, width, components, space);
      return { done: false, value: output };
    },
  };
}

function writeColorRow(
  row: Uint8Array,
  output: Uint8Array,
  width: number,
  components: number,
  space: DeviceKind,
): void {
  if (space === 'cmyk' && components === CMYK_COMPONENTS) writeCmykRow(row, output, width);
  else if (space === 'gray') writeGrayRow(row, output, width, components);
  else writeRgbRow(row, output, width, components);
}

function writeGrayRow(
  row: Uint8Array,
  output: Uint8Array,
  width: number,
  components: number,
): void {
  for (let x = 0; x < width; x++) {
    const value = row[x * components] ?? 0;
    const destination = x * CHANNELS;
    output[destination] = value;
    output[destination + 1] = value;
    output[destination + 2] = value;
  }
}

function writeRgbRow(row: Uint8Array, output: Uint8Array, width: number, components: number): void {
  for (let x = 0; x < width; x++) {
    const source = x * components;
    const destination = x * CHANNELS;
    output[destination] = row[source] ?? 0;
    output[destination + 1] = row[source + 1] ?? 0;
    output[destination + 2] = row[source + 2] ?? 0;
  }
}

export function createMaskedRows(
  width: number,
  components: number,
  space: DeviceKind,
  baseRows: ComponentRows,
  masks: ImageMaskSet,
): Iterator<Uint8Array> {
  const base = baseRows.rows();
  const alpha = masks.rows();
  const matte = masks.matte;
  const keepsColors = space === 'rgb' && components === CHANNELS;
  const blackMatte = matte?.every((component) => component === 0) ?? false;
  const colors = new Uint8Array(matte === undefined && !keepsColors ? width * CHANNELS : 0);
  return {
    next(): IteratorResult<Uint8Array> {
      const baseNext = base.next();
      if (baseNext.done) return { done: true, value: undefined };
      const alphaNext = alpha.next();
      if (alphaNext.done === true) {
        throw new ImageError('La máscara de imagen termina antes que la imagen');
      }
      const row = baseNext.value;
      const alphaRow = alphaNext.value;
      if (row.length < width * components) {
        throw new ImageError('Una fila de imagen tiene menos componentes de los declarados');
      }
      if (alphaRow.length < width) {
        throw new ImageError('Una fila de máscara tiene menos píxeles de los declarados');
      }
      const output = new Uint8Array(width * RGBA_CHANNELS);
      if (matte === undefined) {
        if (!keepsColors) writeColorRow(row, colors, width, components, space);
        premultiplyRow(keepsColors ? row : colors, alphaRow, output, width);
        return { done: false, value: output };
      }
      if (keepsColors && blackMatte) {
        limitToAlpha(row, alphaRow, output, width);
        return { done: false, value: output };
      }
      for (let x = 0; x < width; x++) {
        const alphaByte = alphaRow[x] ?? 0;
        const alpha = alphaByte / MAX_COMPONENT_VALUE;
        const source = x * components;
        const destination = x * RGBA_CHANNELS;
        let red: number;
        let green: number;
        let blue: number;
        if (space === 'gray') {
          const level = normalizedComponent(row, source, 0, matte, alpha);
          red = level;
          green = level;
          blue = level;
        } else if (space === 'rgb') {
          red = normalizedComponent(row, source, 0, matte, alpha);
          green = normalizedComponent(row, source, 1, matte, alpha);
          blue = normalizedComponent(row, source, 2, matte, alpha);
        } else {
          const cyan = normalizedComponent(row, source, 0, matte, alpha);
          const magenta = normalizedComponent(row, source, 1, matte, alpha);
          const yellow = normalizedComponent(row, source, 2, matte, alpha);
          const black = normalizedComponent(row, source, 3, matte, alpha);
          writeCmykRgb(cyan, magenta, yellow, black, converted);
          red = converted[0] ?? 0;
          green = converted[1] ?? 0;
          blue = converted[2] ?? 0;
        }
        output[destination] = toByte(red * alpha);
        output[destination + 1] = toByte(green * alpha);
        output[destination + 2] = toByte(blue * alpha);
        output[destination + 3] = alphaByte;
      }
      return { done: false, value: output };
    },
  };
}

export function premultiplyRow(
  colors: Uint8Array,
  alphaRow: Uint8Array,
  output: Uint8Array<ArrayBuffer>,
  width: number,
): void {
  const words = new Int32Array(output.buffer, output.byteOffset, width);
  for (let x = 0; x < width; x++) {
    const alpha = alphaRow[x] ?? 0;
    if (alpha === 0) {
      words[x] = 0;
      continue;
    }
    const source = x * CHANNELS;
    const redBlue = (colors[source] ?? 0) | ((colors[source + 2] ?? 0) << BLUE_SHIFT);
    const green = colors[source + 1] ?? 0;
    words[x] =
      alpha === MAX_COMPONENT_VALUE
        ? redBlue | (green << GREEN_SHIFT) | OPAQUE_WORD
        : scaledPair(redBlue, alpha) |
          (scaledPair(green, alpha) << GREEN_SHIFT) |
          (alpha << ALPHA_SHIFT);
  }
}

function limitToAlpha(
  colors: Uint8Array,
  alphaRow: Uint8Array,
  output: Uint8Array<ArrayBuffer>,
  width: number,
): void {
  const words = new Int32Array(output.buffer, output.byteOffset, width);
  for (let x = 0; x < width; x++) {
    const alpha = alphaRow[x] ?? 0;
    if (alpha === 0) continue;
    const source = x * CHANNELS;
    const red = Math.min(colors[source] ?? 0, alpha);
    const green = Math.min(colors[source + 1] ?? 0, alpha);
    const blue = Math.min(colors[source + 2] ?? 0, alpha);
    words[x] = red | (green << GREEN_SHIFT) | (blue << BLUE_SHIFT) | (alpha << ALPHA_SHIFT);
  }
}

function scaledPair(pair: number, alpha: number): number {
  const rounded = Math.imul(pair, alpha) + HALF_PAIR;
  return ((rounded + ((rounded >>> SCALE_BITS) & PAIR_MASK)) >>> SCALE_BITS) & PAIR_MASK;
}

function normalizedComponent(
  row: Uint8Array,
  source: number,
  component: number,
  matte: readonly number[],
  alpha: number,
): number {
  const stored = (row[source + component] ?? 0) / MAX_COMPONENT_VALUE;
  if (alpha <= 0) return 0;
  return clamp01((stored - (1 - alpha) * (matte[component] ?? 0)) / alpha);
}

function toByte(value: number): number {
  return Math.round(clamp01(value) * MAX_COMPONENT_VALUE);
}

function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}
