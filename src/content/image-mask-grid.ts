import { ImageError } from '../images/image-error.ts';
import type { ImageExtent } from '../images/image-extent.ts';
import type { ImageDimensions } from './image-fields.ts';
import type { ImageMaskSet } from './image-mask.ts';

export type ImageGrid = ImageDimensions & {
  readonly extent: ImageExtent | undefined;
  readonly declared: ImageDimensions;
};

type Spans = {
  readonly from: Float64Array;
  readonly to: Float64Array;
};

const STEP_TOLERANCE = 1e-9;

export function sharesGrid(mask: ImageMaskSet, base: ImageGrid): boolean {
  const first = mask.extent;
  const second = base.extent;
  return (
    mask.width === base.width &&
    mask.height === base.height &&
    first?.left === second?.left &&
    first?.top === second?.top &&
    first?.width === second?.width &&
    first?.height === second?.height
  );
}

export function alignMask(mask: ImageMaskSet, base: ImageGrid): ImageMaskSet {
  const { declared } = base;
  if (sharesGrid(mask, base)) return mask;
  if (mask.declared.width !== declared.width || mask.declared.height !== declared.height) {
    return mask;
  }
  const extent = base.extent ?? { left: 0, top: 0, width: base.width, height: base.height };
  const own = mask.extent ?? { left: 0, top: 0, width: mask.width, height: mask.height };
  const finest = 1 - STEP_TOLERANCE;
  const coarser = own.width < extent.width * finest || own.height < extent.height * finest;
  if (mask.matte === undefined && (base.extent === undefined || coarser)) return mask;
  const columns = spansOf(base.width, extent.left, extent.width, mask.width, own.left, own.width);
  const rows = spansOf(base.height, extent.top, extent.height, mask.height, own.top, own.height);
  return {
    width: base.width,
    height: base.height,
    extent: base.extent,
    problem: mask.problem,
    matte: mask.matte,
    declared: mask.declared,
    rows: () => averageRows(mask.rows(), columns, rows),
  };
}

function spansOf(
  cells: number,
  start: number,
  length: number,
  size: number,
  maskStart: number,
  maskLength: number,
): Spans {
  const from = new Float64Array(cells);
  const to = new Float64Array(cells);
  const scale = maskLength / length;
  const end = Math.min(size, maskStart + maskLength);
  for (let cell = 0; cell < cells; cell++) {
    const low = Math.max(maskStart, maskStart + (cell - start) * scale);
    const high = Math.min(end, maskStart + (cell + 1 - start) * scale);
    if (high > low) {
      from[cell] = low;
      to[cell] = high;
      continue;
    }
    const nearest = Math.min(Math.ceil(end) - 1, Math.max(Math.floor(maskStart), Math.floor(low)));
    from[cell] = nearest;
    to[cell] = nearest + 1;
  }
  return { from, to };
}

function averageRows(
  source: Iterator<Uint8Array>,
  columns: Spans,
  rows: Spans,
): Iterator<Uint8Array> {
  const width = columns.from.length;
  const line = new Float64Array(width);
  const sums = new Float64Array(width);
  let loaded = -1;
  let y = 0;
  function load(target: number): void {
    let row: Uint8Array | undefined;
    while (loaded < target) {
      const next = source.next();
      if (next.done === true) throw new ImageError('La máscara termina antes que la imagen');
      row = next.value;
      loaded += 1;
    }
    if (row !== undefined) averageLine(row, columns, line);
  }
  return {
    next(): IteratorResult<Uint8Array> {
      if (y >= rows.from.length) return { done: true, value: undefined };
      const top = rows.from[y] ?? 0;
      const bottom = rows.to[y] ?? 0;
      sums.fill(0);
      for (let row = Math.floor(top); row < bottom; row++) {
        load(row);
        const weight = Math.min(row + 1, bottom) - Math.max(row, top);
        for (let x = 0; x < width; x++) sums[x] = (sums[x] ?? 0) + (line[x] ?? 0) * weight;
      }
      const output = new Uint8Array(width);
      for (let x = 0; x < width; x++) output[x] = Math.round((sums[x] ?? 0) / (bottom - top));
      y += 1;
      return { done: false, value: output };
    },
  };
}

function averageLine(row: Uint8Array, { from, to }: Spans, line: Float64Array): void {
  for (let x = 0; x < line.length; x++) {
    const left = from[x] ?? 0;
    const right = to[x] ?? 0;
    let sum = 0;
    for (let column = Math.floor(left); column < right; column++) {
      sum += (row[column] ?? 0) * (Math.min(column + 1, right) - Math.max(column, left));
    }
    line[x] = sum / (right - left);
  }
}
