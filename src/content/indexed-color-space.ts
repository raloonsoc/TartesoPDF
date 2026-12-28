import type { CosDocument } from '../cos/document.ts';
import type { PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { CHANNEL_MAX, type ColorSpace, writeRgb } from './color-space.ts';

const RGB_CHANNELS = 3;
const MAX_HIVAL = 255;
const MAX_LOOKUP_BYTES = 1 << 20;

export function createIndexedSpace(
  document: CosDocument,
  base: ColorSpace,
  highest: number,
  lookupObject: PdfObject | undefined,
): ColorSpace {
  const hival = Math.min(MAX_HIVAL, Math.max(0, Math.round(highest)));
  const lookup = readLookup(document, lookupObject);
  if (base.kind === 'none') return base;
  const table = new Float64Array((hival + 1) * base.components);
  for (let index = 0; index < table.length; index++) {
    const channel = index % base.components;
    const low = base.ranges[2 * channel] ?? 0;
    const high = base.ranges[2 * channel + 1] ?? 1;
    table[index] = low + ((lookup[index] ?? 0) / CHANNEL_MAX) * (high - low);
  }
  const palette = new Float64Array((hival + 1) * RGB_CHANNELS);
  const color = new Float64Array(base.components);
  const rgb = new Float64Array(RGB_CHANNELS);
  for (let index = 0; index <= hival; index++) {
    for (let channel = 0; channel < color.length; channel++) {
      color[channel] = table[index * color.length + channel] ?? 0;
    }
    writeRgb(base, color, rgb);
    palette.set(rgb, index * RGB_CHANNELS);
  }
  return {
    kind: 'indexed',
    components: 1,
    ranges: Float64Array.of(0, hival),
    base,
    table,
    palette,
  };
}

function readLookup(document: CosDocument, object: PdfObject | undefined): Uint8Array {
  const value = document.resolve(object ?? null);
  if (value !== null && typeof value === 'object') {
    if (value.kind === 'string') return value.bytes;
    if (value.kind === 'stream') return document.readStream(value, MAX_LOOKUP_BYTES);
  }
  throw new PdfError('La tabla no es una cadena ni un stream');
}
