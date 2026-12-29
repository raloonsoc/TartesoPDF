import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';
import type { Color, DrawImage, TransferTable } from './draw-target.ts';
import type { GraphicsState } from './graphics-state.ts';
import { isJpxStream } from './image-jpx.ts';

export const TRANSFER_LEVELS = 256;
export const TRANSFER_CHANNELS = 3;

const MAX_LEVEL = TRANSFER_LEVELS - 1;
const RGB_BYTES = 3;
const RGBA_BYTES = 4;

export function fillTransfer(state: GraphicsState): TransferTable | undefined {
  return opaqueTransfer(state, state.fillAlpha);
}

export function strokeTransfer(state: GraphicsState): TransferTable | undefined {
  return opaqueTransfer(state, state.strokeAlpha);
}

export function transferColor(table: TransferTable | undefined, color: Color): Color {
  if (table === undefined) return color;
  return {
    red: table[color.red] ?? 0,
    green: table[TRANSFER_LEVELS + color.green] ?? 0,
    blue: table[2 * TRANSFER_LEVELS + color.blue] ?? 0,
  };
}

export function transferSample(table: TransferTable, sample: Float64Array): void {
  for (let channel = 0; channel < TRANSFER_CHANNELS; channel++) {
    const level = Math.round(Math.min(1, Math.max(0, sample[channel] ?? 0)) * MAX_LEVEL);
    sample[channel] = (table[channel * TRANSFER_LEVELS + level] ?? 0) / MAX_LEVEL;
  }
}

export function carriesSoftMaskInData(document: CosDocument, dictionary: PdfDictionary): boolean {
  if (!isJpxStream(document, dictionary)) return false;
  const inData = document.resolve(dictionary.entries.get('SMaskInData') ?? null);
  return typeof inData === 'number' && inData > 0;
}

export function markTranslucentCell(state: GraphicsState): void {
  if (state.cell !== undefined) state.cell.opaque = false;
}

export function transferImage(table: TransferTable, image: DrawImage): DrawImage {
  const stride = image.format === 'rgb' ? RGB_BYTES : RGBA_BYTES;
  return {
    ...image,
    averaged: undefined,
    rows: () => transferRows(table, stride, image.rows()),
  };
}

function transferRows(
  table: TransferTable,
  stride: number,
  rows: Iterator<Uint8Array>,
): Iterator<Uint8Array> {
  return {
    next(): IteratorResult<Uint8Array> {
      const next = rows.next();
      if (next.done) return { done: true, value: undefined };
      return { done: false, value: transferRow(table, stride, next.value) };
    },
    return(): IteratorResult<Uint8Array> {
      rows.return?.();
      return { done: true, value: undefined };
    },
  };
}

function transferRow(table: TransferTable, stride: number, row: Uint8Array): Uint8Array {
  const output = row.slice();
  for (let start = 0; start + stride <= row.length; start += stride) {
    const alpha = stride === RGBA_BYTES ? (row[start + RGB_BYTES] ?? 0) : MAX_LEVEL;
    if (alpha === 0) continue;
    for (let channel = 0; channel < TRANSFER_CHANNELS; channel++) {
      const stored = row[start + channel] ?? 0;
      const level = Math.min(MAX_LEVEL, Math.round((stored * MAX_LEVEL) / alpha));
      const mapped = table[channel * TRANSFER_LEVELS + level] ?? 0;
      output[start + channel] = Math.round((mapped * alpha) / MAX_LEVEL);
    }
  }
  return output;
}

function opaqueTransfer(state: GraphicsState, alpha: number): TransferTable | undefined {
  if (alpha !== 1 || state.blendMode !== 'normal' || state.softMask !== undefined) {
    markTranslucentCell(state);
    return undefined;
  }
  if (state.transferBlocked || state.cell !== undefined) return undefined;
  return state.transfer;
}
