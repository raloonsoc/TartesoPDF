import type { WorkCharge } from './coverage.ts';
import { checkImageWork, type ImagePlane, MAX_BUFFERED_SOURCE_BYTES } from './image-draw-types.ts';
import { RasterError } from './raster-error.ts';

const MIN_REDUCED_PIXELS = 1 << 20;
const SAMPLES_PER_DEVICE_PIXEL = 16;
const SAMPLES_PER_IMAGE_PIXEL = 16;

const reductions = new WeakMap<ImagePlane, ImagePlane>();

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
  const known = reductions.get(plane);
  if (known?.width === width && known.height === height) return known;
  const work = plane.width * plane.height;
  checkImageWork(work);
  charge?.(work);
  const reduced = averagePlane(plane, width, height);
  reductions.set(plane, reduced);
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
  const data = new Uint8Array(width * height);
  const columnEnds = cellEnds(plane.width, width);
  const rowEnds = cellEnds(plane.height, height);
  const sums = new Float64Array(width);
  const source = plane.rows();
  let sourceRow = 0;
  for (let y = 0; y < height; y++) {
    const firstRow = sourceRow;
    const lastRow = rowEnds[y] ?? 0;
    sums.fill(0);
    for (; sourceRow < lastRow; sourceRow++) addRow(sums, source.next(), plane.width, columnEnds);
    let start = 0;
    for (let x = 0; x < width; x++) {
      const end = columnEnds[x] ?? 0;
      const samples = (end - start) * (lastRow - firstRow);
      data[y * width + x] = Math.round((sums[x] ?? 0) / samples);
      start = end;
    }
  }
  return { width, height, rows: () => planeRows(data, width, height) };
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
  next: IteratorResult<Uint8Array>,
  width: number,
  columnEnds: Int32Array,
): void {
  if (next.done) throw new RasterError('La máscara de la imagen no entrega todas sus filas');
  const row = next.value;
  if (row.length < width) {
    throw new RasterError('Una fila de máscara tiene menos píxeles de los declarados');
  }
  let x = 0;
  for (let cell = 0; cell < sums.length; cell++) {
    const end = columnEnds[cell] ?? 0;
    let sum = 0;
    for (; x < end; x++) sum += row[x] ?? 0;
    sums[cell] = (sums[cell] ?? 0) + sum;
  }
}

function* planeRows(data: Uint8Array, width: number, height: number): Generator<Uint8Array> {
  for (let y = 0; y < height; y++) yield data.subarray(y * width, (y + 1) * width);
}
