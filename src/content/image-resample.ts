import { ImageError } from '../images/image-error.ts';
import type { ImageDimensions } from './image-fields.ts';

export function resampleRows<Row extends Uint8Array | Uint16Array>(
  rows: Iterator<Row>,
  from: ImageDimensions,
  to: ImageDimensions,
  components: number,
  allocate: (length: number) => Row,
): Iterator<Row> {
  if (from.width === to.width && from.height === to.height) return rows;
  let outputRow = 0;
  let sourceRow = -1;
  let output: Row | undefined;
  return {
    next(): IteratorResult<Row> {
      if (outputRow >= to.height) return { done: true, value: undefined };
      const wanted = nearestSample(outputRow, from.height, to.height);
      let fresh: Row | undefined;
      while (sourceRow < wanted) {
        const next = rows.next();
        if (next.done === true) return { done: true, value: undefined };
        fresh = next.value;
        sourceRow += 1;
      }
      if (fresh !== undefined) output = stretchRow(fresh, from.width, to.width);
      outputRow += 1;
      if (output === undefined) return { done: true, value: undefined };
      return { done: false, value: output };
    },
  };

  function stretchRow(row: Row, sourceWidth: number, width: number): Row {
    if (row.length < sourceWidth * components) {
      throw new ImageError('Una fila de imagen tiene menos componentes de los declarados');
    }
    const stretched = allocate(width * components);
    for (let x = 0; x < width; x++) {
      const source = nearestSample(x, sourceWidth, width) * components;
      for (let component = 0; component < components; component++) {
        stretched[x * components + component] = row[source + component] ?? 0;
      }
    }
    return stretched;
  }
}

function nearestSample(index: number, sourceSize: number, size: number): number {
  return Math.min(sourceSize - 1, Math.floor(((index + 0.5) * sourceSize) / size));
}
