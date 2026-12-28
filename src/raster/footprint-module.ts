import {
  bufferRows,
  type ImageChannels,
  imageExtent,
  type RasterImage,
  type RasterMatrix,
} from './image-draw-types.ts';
import { lineMemory } from './line-memory.ts';
import {
  createPixelMemory,
  type PixelMemory,
  pixelOperations,
  SURFACE_ADDRESS,
} from './pixel-module.ts';
import { RasterError } from './raster-error.ts';

const SOURCE_PADDING = 4;
const MAX_IDLE_BYTES = 16 * 1024 * 1024;
export const MAX_FOOTPRINT_PIXELS = 2048;

export type FootprintRows = {
  readonly colors: Float32Array;
  readonly weights: Float32Array;
  average(x: number, y: number, count: number): void;
};

let idle: PixelMemory | undefined;

export function withFootprintRows(
  image: RasterImage,
  channels: ImageChannels,
  inverse: RasterMatrix,
  color: number,
  draw: (rows: FootprintRows) => void,
): void {
  const { width, height } = image;
  const bytes = width * height * channels;
  const target = takeMemory(bytes + SOURCE_PADDING);
  try {
    const source = new Uint8Array(target.memory.buffer, SURFACE_ADDRESS, bytes);
    bufferRows(image.rows(), width * channels, height, source);
    draw(createRows(target, image, channels, inverse, color));
  } finally {
    if (target.memory.buffer.byteLength <= MAX_IDLE_BYTES) idle = target;
  }
}

function takeMemory(bytes: number): PixelMemory {
  const kept = idle;
  idle = undefined;
  if (kept !== undefined && kept.memory.buffer.byteLength >= SURFACE_ADDRESS + bytes) return kept;
  return createPixelMemory(bytes);
}

function createRows(
  target: PixelMemory,
  image: RasterImage,
  channels: ImageChannels,
  inverse: RasterMatrix,
  color: number,
): FootprintRows {
  const memory = lineMemory(target, MAX_FOOTPRINT_PIXELS, 0);
  if (memory === undefined) {
    throw new RasterError('La fila de la imagen girada no cabe en el módulo de píxeles');
  }
  const { colors, weights } = memory;
  const { average } = pixelOperations(target);
  const { left, top, width, height } = imageExtent(image);
  const { a, b, c, d, e, f } = inverse;
  return {
    colors,
    weights,
    average(x, y, count) {
      average(
        MAX_FOOTPRINT_PIXELS,
        count,
        image.width,
        image.height,
        channels,
        left,
        top,
        left + width,
        top + height,
        a,
        b,
        c,
        d,
        a * x + c * y + e,
        b * x + d * y + f,
        color,
      );
    },
  };
}
