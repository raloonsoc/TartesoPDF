import type { DrawImage } from './draw-target.ts';

export function hideMissingRows(validRows: number, image: DrawImage): DrawImage {
  const { height } = image;
  if (validRows >= height) return image;
  return {
    ...image,
    shownRows: validRows,
    rows: () => repeatLastRow(image.rows(), validRows),
  };
}

export function clearRowsFrom(
  source: Iterator<Uint8Array>,
  validRows: number,
  imageRows: number,
): Iterator<Uint8Array> {
  if (validRows >= imageRows) return source;
  let row = 0;
  return {
    next(): IteratorResult<Uint8Array> {
      const next = source.next();
      if (next.done) return next;
      row += 1;
      if (row <= validRows) return next;
      return { done: false, value: new Uint8Array(next.value.length) };
    },
  };
}

function repeatLastRow(source: Iterator<Uint8Array>, validRows: number): Iterator<Uint8Array> {
  let row = 0;
  let last: Uint8Array | undefined;
  return {
    next(): IteratorResult<Uint8Array> {
      const next = source.next();
      if (next.done) return next;
      row += 1;
      if (row === validRows) last = next.value.slice();
      if (row <= validRows || last === undefined) return next;
      return { done: false, value: last };
    },
  };
}
