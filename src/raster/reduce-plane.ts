import type { WorkCharge } from './coverage.ts';
import {
  checkImageWork,
  type ImagePlane,
  imageChannels,
  MAX_BUFFERED_SOURCE_BYTES,
  type RasterImage,
} from './image-draw-types.ts';
import { RasterError } from './raster-error.ts';

const MIN_REDUCED_PIXELS = 1 << 20;
const SAMPLES_PER_DEVICE_PIXEL = 16;
const SAMPLES_PER_IMAGE_PIXEL = 16;

const planeReductions = new WeakMap<ImagePlane, ImagePlane>();

export function reducePlane(
  plane: ImagePlane,
  image: ImagePlane,
  deviceWidth: number,
  deviceHeight: number,
  charge?: WorkCharge,
): ImagePlane {
  if (plane.width * plane.height < MIN_REDUCED_PIXELS) return plane;
  const width = reducedSize(plane.width, image.width, deviceWidth);
  const height = reducedSize(plane.height, image.height, deviceHeight);
  if (width === plane.width && height === plane.height) return plane;
  if (width * height > MAX_BUFFERED_SOURCE_BYTES) return plane;
  const known = planeReductions.get(plane);
  if (known?.width === width && known.height === height) return known;
  const work = plane.width * plane.height;
  checkImageWork(work);
  charge?.(work);
  const reduced = averagePlane(plane, width, height);
  planeReductions.set(plane, reduced);
  return reduced;
}

function reducedSize(size: number, imageSize: number, deviceSize: number): number {
  const needed = Math.max(
    imageSize * SAMPLES_PER_IMAGE_PIXEL,
    deviceSize * SAMPLES_PER_DEVICE_PIXEL,
  );
  const halvings = Math.floor(Math.log2(size / needed));
  if (!(halvings > 0)) return size;
  return Math.max(1, Math.floor(size / 2 ** halvings));
}

function averagePlane(plane: ImagePlane, width: number, height: number): ImagePlane {
  const { data, sourceRows } = averageRows(plane, width, height, 1);
  if (sourceRows < plane.height) {
    throw new RasterError('La máscara de la imagen no entrega todas sus filas');
  }
  return { width, height, rows: () => planeRows(data, width, height) };
}

export type Reduction = {
  readonly image: RasterImage;
  readonly validRows: number;
};

const imageReductions: ReductionCache = new WeakMap();

export function reduceImage(
  image: RasterImage,
  width: number,
  height: number,
  charge?: WorkCharge,
  channels = imageChannels(image),
): Reduction {
  const known = knownReduction(imageReductions, image, width, height);
  if (known !== undefined) return known;
  const { data, sourceRows } = averageRows(image, width, height, channels, charge);
  const rowBytes = width * channels;
  const reduction: Reduction = {
    image: {
      width,
      height,
      format: image.format ?? 'rgb',
      rows: () => planeRows(data, rowBytes, height),
    },
    validRows: (sourceRows * height) / image.height,
  };
  rememberReduction(imageReductions, image, reduction);
  return reduction;
}

export type ReductionCache = WeakMap<RasterImage, Map<string, Reduction>>;

export function knownReduction(
  cache: ReductionCache,
  source: RasterImage,
  width: number,
  height: number,
): Reduction | undefined {
  return cache.get(source)?.get(`${width}x${height}`);
}

export function rememberReduction(
  cache: ReductionCache,
  source: RasterImage,
  reduction: Reduction,
): void {
  const bySize = cache.get(source) ?? new Map<string, Reduction>();
  let kept = 0;
  for (const { image } of [reduction, ...bySize.values()]) {
    kept += image.width * image.height * imageChannels(image);
  }
  if (kept > MAX_BUFFERED_SOURCE_BYTES) bySize.clear();
  bySize.set(`${reduction.image.width}x${reduction.image.height}`, reduction);
  cache.set(source, bySize);
}

function averageRows(
  plane: ImagePlane,
  width: number,
  height: number,
  channels: number,
  charge?: WorkCharge,
): { readonly data: Uint8Array; readonly sourceRows: number } {
  const rowBytes = width * channels;
  if (rowBytes * height > MAX_BUFFERED_SOURCE_BYTES) {
    throw new RasterError('La imagen reducida supera el tope de memoria intermedia');
  }
  const data = new Uint8Array(rowBytes * height);
  const columnEnds = cellEnds(plane.width, width);
  const rowEnds = cellEnds(plane.height, height);
  const sums = new Float64Array(rowBytes);
  const sourceBytes = plane.width * channels;
  const source = plane.rows();
  let sourceRow = 0;
  let ended = false;
  try {
    for (let y = 0; y < height; y++) {
      const firstRow = sourceRow;
      const lastRow = rowEnds[y] ?? 0;
      sums.fill(0);
      while (!ended && sourceRow < lastRow) {
        charge?.(sourceBytes);
        const next = source.next();
        if (next.done) {
          ended = true;
          break;
        }
        if (next.value.length < sourceBytes) {
          throw new RasterError('Una fila de imagen tiene menos píxeles de los declarados');
        }
        addRow(sums, next.value, columnEnds, channels);
        sourceRow += 1;
      }
      if (sourceRow === firstRow) {
        data.copyWithin(y * rowBytes, (y - 1) * rowBytes, y * rowBytes);
        continue;
      }
      writeCells(data, y * rowBytes, sums, columnEnds, channels, sourceRow - firstRow);
    }
  } finally {
    source.return?.();
  }
  return { data, sourceRows: sourceRow };
}

function writeCells(
  data: Uint8Array,
  offset: number,
  sums: Float64Array,
  columnEnds: Int32Array,
  channels: number,
  rows: number,
): void {
  let start = 0;
  for (let cell = 0; cell < columnEnds.length; cell++) {
    const end = columnEnds[cell] ?? 0;
    const samples = (end - start) * rows;
    for (let channel = 0; channel < channels; channel++) {
      const index = cell * channels + channel;
      data[offset + index] = Math.round((sums[index] ?? 0) / samples);
    }
    start = end;
  }
}

function cellEnds(size: number, cells: number): Int32Array {
  const ends = new Int32Array(cells);
  for (let index = 0; index < cells; index++) {
    ends[index] = Math.round(((index + 1) * size) / cells);
  }
  return ends;
}

function addRow(
  sums: Float64Array,
  row: Uint8Array,
  columnEnds: Int32Array,
  channels: number,
): void {
  for (let channel = 0; channel < channels; channel++) {
    let at = channel;
    for (let cell = 0; cell < columnEnds.length; cell++) {
      const end = (columnEnds[cell] ?? 0) * channels;
      let sum = 0;
      for (; at < end; at += channels) sum += row[at] ?? 0;
      const index = cell * channels + channel;
      sums[index] = (sums[index] ?? 0) + sum;
    }
  }
}

export function* planeRows(
  data: Uint8Array,
  rowBytes: number,
  height: number,
): Generator<Uint8Array> {
  for (let y = 0; y < height; y++) yield data.subarray(y * rowBytes, (y + 1) * rowBytes);
}
