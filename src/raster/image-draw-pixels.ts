import { compositePixel, compositePremultipliedPixel, type PaintOptions } from './composite.ts';
import type { ImageChannels } from './image-draw-types.ts';
import type { PixelSource } from './paint-source.ts';
import { RasterError } from './raster-error.ts';
import type { Color, Surface } from './surface.ts';

const CHANNELS = 4;
const MAX_CHANNEL = 255;
const ALPHA_MAX = 255;
const SAMPLE = new Float64Array(4);

export type StencilInk =
  | { readonly kind: 'color'; readonly color: Color }
  | { readonly kind: 'source'; readonly source: PixelSource };

export function resampleAlignedRow(
  row: Uint8Array,
  width: number,
  channels: ImageChannels,
  innerStart: Float64Array,
  innerEnd: Float64Array,
  innerPixelStart: Int32Array,
  innerPixelEnd: Int32Array,
  innerCount: number,
  output: Float32Array,
): void {
  if (row.length < width * channels) {
    throw new RasterError('Una fila de imagen tiene menos píxeles de los declarados');
  }
  for (let index = 0; index < innerCount; index++) {
    const start = innerStart[index] ?? 0;
    const end = innerEnd[index] ?? 0;
    const length = end - start;
    if (length <= 0) continue;
    const first = innerPixelStart[index] ?? 0;
    const last = (innerPixelEnd[index] ?? 0) - 1;
    const leading = Math.max(0, Math.min(first + 1, end) - Math.max(first, start));
    const trailing = last > first ? Math.max(0, end - last) : 0;
    const target = index * CHANNELS;
    const from = first * channels;
    const to = last * channels;
    if (channels !== 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let source = from + channels; source < to; source += channels) {
        red += row[source] ?? 0;
        green += row[source + 1] ?? 0;
        blue += row[source + 2] ?? 0;
      }
      red += (row[from] ?? 0) * leading + (row[to] ?? 0) * trailing;
      green += (row[from + 1] ?? 0) * leading + (row[to + 1] ?? 0) * trailing;
      blue += (row[from + 2] ?? 0) * leading + (row[to + 2] ?? 0) * trailing;
      output[target] = red / length;
      output[target + 1] = green / length;
      output[target + 2] = blue / length;
    }
    if (channels === 3) {
      output[target + 3] = 1;
      continue;
    }
    const alphaChannel = channels - 1;
    let alpha = 0;
    for (let source = from + channels + alphaChannel; source < to; source += channels) {
      alpha += row[source] ?? 0;
    }
    alpha += (row[from + alphaChannel] ?? 0) * leading + (row[to + alphaChannel] ?? 0) * trailing;
    output[target + 3] = alpha / ALPHA_MAX / length;
  }
}

export function blendPixel(
  surface: Surface,
  x: number,
  y: number,
  red: number,
  green: number,
  blue: number,
  alpha: number,
  coverage: number,
  paint?: PaintOptions,
  ink?: StencilInk,
): void {
  if (ink !== undefined) {
    blendInk(surface, x, y, ink, alpha * coverage, paint);
    return;
  }
  compositePremultipliedPixel(
    surface,
    x,
    y,
    red / MAX_CHANNEL,
    green / MAX_CHANNEL,
    blue / MAX_CHANNEL,
    alpha,
    coverage,
    paint,
  );
}

function blendInk(
  surface: Surface,
  x: number,
  y: number,
  ink: StencilInk,
  coverage: number,
  paint: PaintOptions | undefined,
): void {
  if (!(coverage > 0)) return;
  if (ink.kind === 'color') {
    const { red, green, blue } = ink.color;
    compositePixel(
      surface,
      x,
      y,
      red / MAX_CHANNEL,
      green / MAX_CHANNEL,
      blue / MAX_CHANNEL,
      1,
      coverage,
      paint,
    );
    return;
  }
  ink.source.sample(x + 0.5, y + 0.5, SAMPLE);
  compositePixel(
    surface,
    x,
    y,
    SAMPLE[0] ?? 0,
    SAMPLE[1] ?? 0,
    SAMPLE[2] ?? 0,
    SAMPLE[3] ?? 0,
    coverage,
    paint,
  );
}
