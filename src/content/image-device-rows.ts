import { ImageError } from '../images/image-error.ts';
import type { ComponentRows } from './image-component-rows.ts';
import type { ImageMaskSet } from './image-mask.ts';

const MAX_COMPONENT_VALUE = 255;
const CHANNELS = 3;
const RGBA_CHANNELS = 4;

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
      for (let x = 0; x < width; x++) {
        const source = x * components;
        const destination = x * CHANNELS;
        if (space === 'gray') {
          const value = row[source] ?? 0;
          output[destination] = value;
          output[destination + 1] = value;
          output[destination + 2] = value;
          continue;
        }
        const red = (row[source] ?? 0) / MAX_COMPONENT_VALUE;
        const green = (row[source + 1] ?? 0) / MAX_COMPONENT_VALUE;
        const blue = (row[source + 2] ?? 0) / MAX_COMPONENT_VALUE;
        if (space === 'rgb') {
          output[destination] = toByte(red);
          output[destination + 1] = toByte(green);
          output[destination + 2] = toByte(blue);
          continue;
        }
        const black = (row[source + 3] ?? 0) / MAX_COMPONENT_VALUE;
        output[destination] = toByte(1 - Math.min(1, red + black));
        output[destination + 1] = toByte(1 - Math.min(1, green + black));
        output[destination + 2] = toByte(1 - Math.min(1, blue + black));
      }
      return { done: false, value: output };
    },
  };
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
          red = 1 - Math.min(1, cyan + black);
          green = 1 - Math.min(1, magenta + black);
          blue = 1 - Math.min(1, yellow + black);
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

function normalizedComponent(
  row: Uint8Array,
  source: number,
  component: number,
  matte: readonly number[] | undefined,
  alpha: number,
): number {
  const stored = (row[source + component] ?? 0) / MAX_COMPONENT_VALUE;
  if (matte === undefined) return stored;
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
