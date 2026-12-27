import type { WorkCharge } from './coverage.ts';
import {
  imageChannels,
  type ImageChannels,
  type ImageExtent,
  imageExtent,
  type RasterImage,
  type RasterMatrix,
} from './image-draw-types.ts';
import { scaleMatrix } from './image-fit.ts';
import { reduceImage } from './reduce-plane.ts';

const MIN_OVERSAMPLED_PIXELS = 1 << 20;
const SOURCE_SAMPLES_PER_DEVICE_PIXEL = 4;

type PlacedImage = {
  readonly image: RasterImage;
  readonly matrix: RasterMatrix;
};

export function reduceOversampled(
  image: RasterImage,
  matrix: RasterMatrix,
  charge?: WorkCharge,
): PlacedImage {
  const extent = imageExtent(image);
  const deviceWidth = Math.hypot(matrix.a, matrix.b) * extent.width;
  const deviceHeight = Math.hypot(matrix.c, matrix.d) * extent.height;
  const coverage =
    image.coverage === undefined
      ? undefined
      : reducedPlane(image.coverage, deviceWidth, deviceHeight, 1, charge);
  const channels = imageChannels(image);
  const reduced = reducedPlane(image, deviceWidth, deviceHeight, channels, charge);
  if (reduced === image && coverage === image.coverage) return { image, matrix };
  return {
    image: { ...reduced, format: image.format ?? 'rgb', coverage },
    matrix: scaleMatrix(matrix, image.width / reduced.width, image.height / reduced.height),
  };
}

function reducedPlane(
  plane: RasterImage,
  deviceWidth: number,
  deviceHeight: number,
  channels: ImageChannels,
  charge: WorkCharge | undefined,
): RasterImage {
  if (plane.width * plane.height < MIN_OVERSAMPLED_PIXELS) return plane;
  const extent = imageExtent(plane);
  const width = halvedSize(plane.width, extent.width, deviceWidth);
  const height = halvedSize(plane.height, extent.height, deviceHeight);
  if (width === plane.width && height === plane.height) return plane;
  const { image, validRows } = reduceImage(plane, width, height, charge, channels);
  if (validRows < height) return plane;
  if (plane.extent === undefined) return image;
  return { ...image, extent: scaledExtent(extent, width / plane.width, height / plane.height) };
}

function halvedSize(size: number, shownSize: number, deviceSize: number): number {
  const halvings = Math.floor(
    Math.log2(shownSize / (deviceSize * SOURCE_SAMPLES_PER_DEVICE_PIXEL)),
  );
  if (!(halvings > 0)) return size;
  return Math.max(1, Math.ceil(size / 2 ** halvings));
}

function scaledExtent(
  { left, top, width, height }: ImageExtent,
  x: number,
  y: number,
): ImageExtent {
  return { left: left * x, top: top * y, width: width * x, height: height * y };
}
