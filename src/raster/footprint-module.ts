import {
  bufferRows,
  type ImageChannels,
  imageExtent,
  type RasterImage,
  type RasterMatrix,
} from './image-draw-types.ts';
import { type ImageRows, MAX_ROW_PIXELS, rowMemory } from './image-rows.ts';
import { type PixelMemory, pixelOperations, SURFACE_ADDRESS } from './pixel-module.ts';
import { withSourceMemory } from './source-memory.ts';

const SOURCE_PADDING = 4;

export function withFootprintRows(
  image: RasterImage,
  channels: ImageChannels,
  inverse: RasterMatrix,
  color: number,
  draw: (rows: ImageRows) => void,
): void {
  const { width, height } = image;
  const bytes = width * height * channels;
  withSourceMemory(bytes + SOURCE_PADDING, (target) => {
    const source = new Uint8Array(target.memory.buffer, SURFACE_ADDRESS, bytes);
    bufferRows(image.rows(), width * channels, height, source);
    draw(createRows(target, image, channels, inverse, color));
  });
}

function createRows(
  target: PixelMemory,
  image: RasterImage,
  channels: ImageChannels,
  inverse: RasterMatrix,
  color: number,
): ImageRows {
  const { colors, weights } = rowMemory(target);
  const { average } = pixelOperations(target);
  const { left, top, width, height } = imageExtent(image);
  const { a, b, c, d, e, f } = inverse;
  return {
    colors,
    weights,
    sample(x, y, count) {
      average(
        MAX_ROW_PIXELS,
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
