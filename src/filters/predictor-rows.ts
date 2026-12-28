import { type PredictorPlan, undoTiffRows, unfilterPngRow } from './predictor.ts';

export type ByteSource = {
  read(target: Uint8Array): number;
};

export type RowSource = {
  next(): Uint8Array | undefined;
  fault?(): string | undefined;
};

export function createRowSource(
  bytes: ByteSource,
  rowBytes: number,
  plan: PredictorPlan | undefined,
): RowSource {
  if (plan?.kind === 'png') return pngRows(bytes, plan);
  const row = new Uint8Array(rowBytes);
  return {
    next() {
      if (bytes.read(row) < rowBytes) return undefined;
      if (plan !== undefined) undoTiffRows(row, plan);
      return row;
    },
  };
}

function pngRows(bytes: ByteSource, { pixelBytes, stride }: PredictorPlan): RowSource {
  let current = new Uint8Array(stride);
  let previous = new Uint8Array(stride);
  let currentRow = current.subarray(1);
  let previousRow = previous.subarray(1);
  let fault: string | undefined;
  return {
    fault: () => fault,
    next() {
      if (fault !== undefined) return undefined;
      [current, previous] = [previous, current];
      [currentRow, previousRow] = [previousRow, currentRow];
      if (bytes.read(current) < stride) return undefined;
      const tag = current[0] ?? 0;
      if (unfilterPngRow(tag, currentRow, previousRow, pixelBytes)) return currentRow;
      fault = `La etiqueta PNG ${tag} no es válida`;
      return undefined;
    },
  };
}
