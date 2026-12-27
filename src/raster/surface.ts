import { RasterError } from './raster-error.ts';

export type Color = {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
};

export type Surface = {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
};

const MAX_SURFACE_PIXELS = 1 << 26;
const CHANNELS = 4;
const MAX_CHANNEL = 255;

export function createSurface(width: number, height: number, background: Color): Surface {
  validateDimensions(width, height);
  validateColor(background);
  const pixels = new Uint8ClampedArray(width * height * CHANNELS);
  for (let index = 0; index < pixels.length; index += CHANNELS) {
    pixels[index] = background.red;
    pixels[index + 1] = background.green;
    pixels[index + 2] = background.blue;
    pixels[index + 3] = MAX_CHANNEL;
  }
  return { width, height, pixels };
}

export function createTransparentSurface(width: number, height: number): Surface {
  validateDimensions(width, height);
  return { width, height, pixels: new Uint8ClampedArray(width * height * CHANNELS) };
}

function validateDimensions(width: number, height: number): void {
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new RasterError(`Dimensiones de superficie no válidas: ${width} × ${height}`);
  }
  if (
    width > MAX_SURFACE_PIXELS ||
    height > MAX_SURFACE_PIXELS ||
    width * height > MAX_SURFACE_PIXELS
  ) {
    throw new RasterError(`La superficie supera el tope de ${MAX_SURFACE_PIXELS} píxeles`);
  }
}

export function validateColor(color: Color): void {
  if (!isChannel(color.red) || !isChannel(color.green) || !isChannel(color.blue)) {
    throw new RasterError('El color debe tener canales enteros entre 0 y 255');
  }
}

function isChannel(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= MAX_CHANNEL;
}
