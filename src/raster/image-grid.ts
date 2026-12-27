import { type ImagePlane, imageExtent } from './image-draw-types.ts';

export type MergedAxis = {
  readonly count: number;
  readonly edges: Float64Array;
  readonly image: Int32Array;
  readonly coverage: Int32Array;
};

export function mergeAxes(imageSize: number, coverageSize: number): MergedAxis {
  const capacity = imageSize + coverageSize;
  const edges = new Float64Array(capacity + 1);
  const image = new Int32Array(capacity);
  const coverage = new Int32Array(capacity);
  const units = imageSize * coverageSize;
  let count = 0;
  let imageIndex = 0;
  let coverageIndex = 0;
  while (imageIndex < imageSize && coverageIndex < coverageSize) {
    const imageEnd = (imageIndex + 1) * coverageSize;
    const coverageEnd = (coverageIndex + 1) * imageSize;
    const end = Math.min(imageEnd, coverageEnd);
    image[count] = imageIndex;
    coverage[count] = coverageIndex;
    count += 1;
    edges[count] = end / units;
    if (imageEnd === end) imageIndex += 1;
    if (coverageEnd === end) coverageIndex += 1;
  }
  return { count, edges, image, coverage };
}

export type AxisWindow = {
  readonly size: number;
  readonly start: number;
  readonly length: number;
};

export function mergeWindows(image: AxisWindow, coverage: AxisWindow): MergedAxis {
  const capacity = image.size + coverage.size;
  const edges = new Float64Array(capacity + 1);
  const imageCells = new Int32Array(capacity);
  const coverageCells = new Int32Array(capacity);
  let count = 0;
  let imageIndex = Math.floor(image.start);
  let coverageIndex = Math.floor(coverage.start);
  let position = 0;
  while (position < 1 && imageIndex < image.size && coverageIndex < coverage.size) {
    const imageEnd = (imageIndex + 1 - image.start) / image.length;
    const coverageEnd = (coverageIndex + 1 - coverage.start) / coverage.length;
    const end = Math.min(1, imageEnd, coverageEnd);
    if (end > position) {
      imageCells[count] = imageIndex;
      coverageCells[count] = coverageIndex;
      count += 1;
      edges[count] = end;
      position = end;
    }
    if (imageEnd <= position) imageIndex += 1;
    if (coverageEnd <= position) coverageIndex += 1;
  }
  return { count, edges, image: imageCells, coverage: coverageCells };
}

export function firstSegment(axis: MergedAxis, start: number): number {
  let low = 0;
  let high = axis.count - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((axis.edges[middle] ?? 0) <= start) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function lastSegment(axis: MergedAxis, end: number): number {
  let low = 0;
  let high = axis.count - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((axis.edges[middle + 1] ?? 0) >= end) high = middle;
    else low = middle + 1;
  }
  return low;
}

export function mergeGrids(
  image: ImagePlane,
  plane: ImagePlane,
): { readonly columns: MergedAxis; readonly rows: MergedAxis } {
  if (image.extent === undefined && plane.extent === undefined) {
    return {
      columns: mergeAxes(image.width, plane.width),
      rows: mergeAxes(image.height, plane.height),
    };
  }
  const first = imageExtent(image);
  const second = imageExtent(plane);
  return {
    columns: mergeWindows(
      { size: image.width, start: first.left, length: first.width },
      { size: plane.width, start: second.left, length: second.width },
    ),
    rows: mergeWindows(
      { size: image.height, start: first.top, length: first.height },
      { size: plane.height, start: second.top, length: second.height },
    ),
  };
}
