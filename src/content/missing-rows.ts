import type { DrawImage } from './draw-target.ts';

const OPAQUE = 255;

export function hideMissingRows(validRows: number, image: DrawImage): DrawImage {
  const { height } = image;
  if (validRows >= height) return image;
  const mask = image.coverage ?? { width: 1, height, rows: () => opaqueRows(1, height) };
  const rows = height * Math.ceil(mask.height / height);
  return {
    ...image,
    coverage: {
      ...mask,
      height: rows,
      rows: () =>
        clearRowsFrom(stretchRows(mask.rows(), mask.height, rows), validRows, height, rows),
    },
  };
}

export function clearRowsFrom(
  source: Iterator<Uint8Array>,
  validRows: number,
  imageRows: number,
  sourceRows = imageRows,
): Iterator<Uint8Array> {
  if (validRows >= imageRows) return source;
  let row = 0;
  return {
    next(): IteratorResult<Uint8Array> {
      const next = source.next();
      if (next.done) return next;
      const end = Math.ceil(((row + 1) * imageRows) / sourceRows);
      row += 1;
      if (end <= validRows) return next;
      return { done: false, value: new Uint8Array(next.value.length) };
    },
  };
}

function* opaqueRows(width: number, height: number): Iterator<Uint8Array> {
  const row = new Uint8Array(width).fill(OPAQUE);
  for (let index = 0; index < height; index += 1) yield row;
}

function stretchRows(source: Iterator<Uint8Array>, from: number, to: number): Iterator<Uint8Array> {
  if (from === to) return source;
  let row = 0;
  let read = 0;
  let current: IteratorResult<Uint8Array> = { done: true, value: undefined };
  return {
    next(): IteratorResult<Uint8Array> {
      if (row >= to) return { done: true, value: undefined };
      const needed = Math.floor((row * from) / to) + 1;
      for (; read < needed; read += 1) current = source.next();
      row += 1;
      return current;
    },
  };
}
