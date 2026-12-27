import { type Clip, clipCoverageAt } from './clip-region.ts';
import type { WorkCharge } from './coverage.ts';
import {
  deviceBounds,
  imageChannels,
  type ImageExtent,
  imageExtent,
  type ImagePlane,
  type RasterImage,
  type RasterMatrix,
} from './image-draw-types.ts';
import { scaleMatrix } from './image-fit.ts';
import { reduceCovered } from './reduce-covered.ts';
import { reduceImage } from './reduce-plane.ts';
import type { Surface } from './surface.ts';

const MIN_OVERSAMPLED_PIXELS = 1 << 20;
const SOURCE_SAMPLES_PER_DEVICE_PIXEL = 4;

type PlacedImage = {
  readonly image: RasterImage;
  readonly matrix: RasterMatrix;
};

type DeviceSize = {
  readonly width: number;
  readonly height: number;
};

export function reduceOversampled(
  surface: Surface,
  image: RasterImage,
  matrix: RasterMatrix,
  charge?: WorkCharge,
  clip?: Clip,
): PlacedImage | undefined {
  const extent = imageExtent(image);
  const device = {
    width: Math.hypot(matrix.a, matrix.b) * extent.width,
    height: Math.hypot(matrix.c, matrix.d) * extent.height,
  };
  const { coverage } = image;
  const oversampled =
    isOversampled(image, device) || (coverage !== undefined && isOversampled(coverage, device));
  if (!oversampled) return { image, matrix };
  if (!showsSomePixel(surface, extent, matrix, clip)) return undefined;
  if (coverage !== undefined) return reduceTogether(image, coverage, matrix, device, charge);
  return reduceAlone(image, matrix, device, charge);
}

function isOversampled(plane: ImagePlane, device: DeviceSize): boolean {
  if (plane.width * plane.height < MIN_OVERSAMPLED_PIXELS) return false;
  const extent = imageExtent(plane);
  return halvings(extent.width, device.width) > 0 || halvings(extent.height, device.height) > 0;
}

function halvings(shownSize: number, deviceSize: number): number {
  const count = Math.floor(Math.log2(shownSize / (deviceSize * SOURCE_SAMPLES_PER_DEVICE_PIXEL)));
  return Math.max(count, 0);
}

function reduceAlone(
  image: RasterImage,
  matrix: RasterMatrix,
  device: DeviceSize,
  charge: WorkCharge | undefined,
): PlacedImage {
  const extent = imageExtent(image);
  const width = Math.ceil(image.width / 2 ** halvings(extent.width, device.width));
  const height = Math.ceil(image.height / 2 ** halvings(extent.height, device.height));
  const reduction = reduceImage(image, width, height, charge);
  if (reduction.validRows < height) return { image, matrix };
  const reduced = reduction.image;
  return {
    image:
      image.extent === undefined
        ? reduced
        : { ...reduced, extent: scaledExtent(extent, width / image.width, height / image.height) },
    matrix: scaleMatrix(matrix, image.width / width, image.height / height),
  };
}

function reduceTogether(
  image: RasterImage,
  coverage: ImagePlane,
  matrix: RasterMatrix,
  device: DeviceSize,
  charge: WorkCharge | undefined,
): PlacedImage {
  const first = imageExtent(image);
  const second = imageExtent(coverage);
  const width = gridSize(first.width, second.width, device.width);
  const height = gridSize(first.height, second.height, device.height);
  const exact =
    (halvings(Math.max(first.width, second.width), device.width) > 0 ||
      (alignsWith(width, first.left, first.width) &&
        alignsWith(width, second.left, second.width))) &&
    (halvings(Math.max(first.height, second.height), device.height) > 0 ||
      (alignsWith(height, first.top, first.height) &&
        alignsWith(height, second.top, second.height)));
  if (!exact) return { image, matrix };
  const reduced = reduceCovered(image, coverage, width, height, charge);
  if (reduced === undefined) return { image, matrix };
  const x = first.width / width;
  const y = first.height / height;
  const channels = imageChannels(image);
  return {
    image: { ...reduced, format: channels === 1 ? 'stencil' : 'rgba-premultiplied' },
    matrix: {
      ...scaleMatrix(matrix, x, y),
      e: matrix.e + matrix.a * first.left + matrix.c * first.top,
      f: matrix.f + matrix.b * first.left + matrix.d * first.top,
    },
  };
}

function gridSize(first: number, second: number, deviceSize: number): number {
  const finest = Math.max(first, second);
  const coarsest = Math.min(first, second);
  const cells = Math.ceil(finest / 2 ** halvings(finest, deviceSize));
  if (!Number.isInteger(coarsest)) return cells;
  const aligned = Math.ceil(cells / coarsest) * coarsest;
  return aligned <= finest ? aligned : cells;
}

function alignsWith(cells: number, start: number, length: number): boolean {
  return start === 0 && cells % length === 0;
}

function showsSomePixel(
  surface: Surface,
  extent: ImageExtent,
  matrix: RasterMatrix,
  clip: Clip | undefined,
): boolean {
  const placed = {
    ...matrix,
    e: matrix.e + matrix.a * extent.left + matrix.c * extent.top,
    f: matrix.f + matrix.b * extent.left + matrix.d * extent.top,
  };
  const bounds = deviceBounds(surface, extent.width, extent.height, placed, clip);
  const determinant = placed.a * placed.d - placed.b * placed.c;
  const uByX = placed.d / determinant;
  const uByY = -placed.c / determinant;
  const vByX = -placed.b / determinant;
  const vByY = placed.a / determinant;
  for (let y = bounds.minimumY; y < bounds.maximumY; y++) {
    for (let x = bounds.minimumX; x < bounds.maximumX; x++) {
      const u = uByX * (x - placed.e) + uByY * (y - placed.f);
      const v = vByX * (x - placed.e) + vByY * (y - placed.f);
      if (u + Math.max(0, uByX) + Math.max(0, uByY) <= 0) continue;
      if (u + Math.min(0, uByX) + Math.min(0, uByY) >= extent.width) continue;
      if (v + Math.max(0, vByX) + Math.max(0, vByY) <= 0) continue;
      if (v + Math.min(0, vByX) + Math.min(0, vByY) >= extent.height) continue;
      if (clip === undefined || clipCoverageAt(clip, x, y) > 0) return true;
    }
  }
  return false;
}

function scaledExtent(
  { left, top, width, height }: ImageExtent,
  x: number,
  y: number,
): ImageExtent {
  return { left: left * x, top: top * y, width: width * x, height: height * y };
}
