import { createModulePixels } from './pixel-module.ts';
import { RasterError } from './raster-error.ts';

export type Color = {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
};

export type Stripes = {
  readonly index: number;
  readonly count: number;
  readonly offset: number;
};

export type Surface = {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly stripes?: Stripes | undefined;
};

export type SurfaceSize = Pick<Surface, 'width' | 'height'>;

export const STRIPE_SHIFT = 4;

const MAX_SURFACE_PIXELS = 1 << 26;
const MIN_MODULE_PIXELS = 1 << 18;
const CHANNELS = 4;
const MAX_CHANNEL = 255;

export function createSurface(width: number, height: number, background: Color): Surface {
  validateDimensions(width, height);
  validateColor(background);
  const pixels = transparentPixels(width, height);
  pixels.set([background.red, background.green, background.blue, MAX_CHANNEL]);
  for (let filled = CHANNELS; filled < pixels.length; filled *= 2) {
    pixels.copyWithin(filled, 0, filled);
  }
  return { width, height, pixels, stripes: undefined };
}

export function createTransparentSurface(width: number, height: number): Surface {
  validateDimensions(width, height);
  return { width, height, pixels: transparentPixels(width, height), stripes: undefined };
}

function transparentPixels(width: number, height: number): Uint8ClampedArray {
  return width * height >= MIN_MODULE_PIXELS
    ? createModulePixels(width, height)
    : new Uint8ClampedArray(width * height * CHANNELS);
}

export function createPageSurface(width: number, height: number): Surface {
  validateDimensions(width, height);
  return { width, height, pixels: createModulePixels(width, height), stripes: undefined };
}

export function paintsRow(surface: Pick<Surface, 'stripes'>, row: number): boolean {
  const stripes = surface.stripes;
  if (stripes === undefined) return true;
  return ((row + stripes.offset) >> STRIPE_SHIFT) % stripes.count === stripes.index;
}

export function withStripes(surface: Surface, stripes: Stripes): Surface {
  const { width, height, pixels } = surface;
  return { width, height, pixels, stripes };
}

export function stripedLike(
  parent: Pick<Surface, 'stripes'>,
  surface: Surface,
  top: number,
): Surface {
  const stripes = parent.stripes;
  if (stripes === undefined) return surface;
  const { index, count, offset } = stripes;
  return withStripes(surface, { index, count, offset: offset + top });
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
