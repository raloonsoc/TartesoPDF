import type { CosDocument } from '../cos/document.ts';
import { findImageRows, type ImageRows } from '../cos/image-rows.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { MAX_DECODED_STREAM_BYTES } from '../cos/stream-data.ts';
import { checkRowSamples, unpackRow, unpackWideRow } from '../images/samples.ts';
import { unpackStencilRow } from '../images/stencil.ts';
import { type ColorSpace, defaultDecode, withoutIccIdentity } from './color-space.ts';
import { declaredComponentCount } from './color-component-count.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import type { DrawImage } from './draw-target.ts';
import { createConvertedRows } from './image-color-rows.ts';
import { createRgbRows, type DeviceKind } from './image-device-rows.ts';
import { readBitsPerComponent, readDecodeArray, type ImageDimensions } from './image-fields.ts';
import { isStencilImage, readPaintedBit } from './image-stencil.ts';

const BITS_PER_BYTE = 8;
const MAX_SAMPLE = 255;
const WIDE_BITS = 16;
const MAX_WIDE_SAMPLE = 65_535;

type Layout = ImageDimensions & {
  readonly components: number;
  readonly bitsPerComponent: number;
};

export function createStreamedImage(
  document: CosDocument,
  stream: PdfStream,
  resources: PdfDictionary | undefined,
  size: ImageDimensions,
  minBytes: number = MAX_DECODED_STREAM_BYTES,
): DrawImage | undefined {
  const { dictionary } = stream;
  const stencil = isStencilImage(document, dictionary);
  const entry = dictionary.entries.get('ColorSpace');
  const components = stencil
    ? 1
    : entry === undefined
      ? undefined
      : declaredComponentCount(document, resources, entry);
  if (components === undefined) return undefined;
  const bitsPerComponent = stencil ? 1 : readBitsPerComponent(document, dictionary);
  const layout = { ...size, components, bitsPerComponent };
  if (rowBytesOf(layout) * size.height <= minBytes) return undefined;
  const hasMask = ['SMask', 'Mask'].some(
    (key) => document.resolve(dictionary.entries.get(key) ?? null) !== null,
  );
  if (hasMask) return undefined;
  checkRowSamples(size.width, components);
  if (stencil) return streamedStencil(document, stream, layout);
  const space = readSpace(document, dictionary, resources);
  if (space === undefined || space.components !== components) return undefined;
  const device = deviceKind(space);
  const open = findRows(document, stream, layout);
  if (open === undefined) return undefined;
  const decode = readDecodeArray(document, dictionary, defaultDecode(space, bitsPerComponent));
  const { width, height } = size;
  return {
    width,
    height,
    format: space.kind === 'none' ? 'rgba-premultiplied' : 'rgb',
    oversized: true,
    rows: () => {
      const source = openedOnFirstRow(open);
      if (device !== undefined) {
        const rows = sampleRows(source, layout, decode);
        if (device === 'rgb') return closing(source, rows);
        return closing(source, createRgbRows(width, components, device, rows));
      }
      const wide = bitsPerComponent === WIDE_BITS;
      const identity = Array.from({ length: components * 2 }, (_, index) => index % 2);
      const rows = wide
        ? wideRows(source, width * components)
        : sampleRows(source, layout, identity);
      const maxSample = wide ? MAX_WIDE_SAMPLE : MAX_SAMPLE;
      return closing(
        source,
        createConvertedRows(width, space, decode, rows, undefined, maxSample, undefined, {
          pixelCount: width * height,
          chargeWork: (units) => document.chargeWork(units),
        }),
      );
    },
  };
}

function streamedStencil(
  document: CosDocument,
  stream: PdfStream,
  layout: Layout,
): DrawImage | undefined {
  const { width, height } = layout;
  const bits = document.resolve(stream.dictionary.entries.get('BitsPerComponent') ?? null);
  if (bits !== null && bits !== 1) return undefined;
  const open = findRows(document, stream, layout);
  if (open === undefined) return undefined;
  const paintedBit = readPaintedBit(document, stream.dictionary);
  return {
    width,
    height,
    format: 'stencil',
    oversized: true,
    rows: () => {
      const source = openedOnFirstRow(open);
      const output = new Uint8Array(width);
      return closing(source, {
        next(): IteratorResult<Uint8Array> {
          const row = source.next();
          if (row === undefined) return { done: true, value: undefined };
          unpackStencilRow(row, paintedBit, output);
          return { done: false, value: output };
        },
      });
    },
  };
}

function rowBytesOf({ width, components, bitsPerComponent }: Layout): number {
  return Math.ceil((width * components * bitsPerComponent) / BITS_PER_BYTE);
}

function findRows(
  document: CosDocument,
  stream: PdfStream,
  layout: Layout,
): (() => ImageRows) | undefined {
  return findImageRows(document, stream, { rowBytes: rowBytesOf(layout), height: layout.height });
}

function openedOnFirstRow(open: () => ImageRows): ImageRows {
  let source: ImageRows | undefined;
  let closed = false;
  return {
    next() {
      if (closed) return undefined;
      source ??= open();
      return source.next();
    },
    close() {
      closed = true;
      source?.close();
    },
  };
}

function wideRows(source: ImageRows, count: number): Iterator<Uint16Array> {
  return {
    next(): IteratorResult<Uint16Array> {
      const row = source.next();
      if (row === undefined) return { done: true, value: undefined };
      return { done: false, value: unpackWideRow(row, 0, count) };
    },
  };
}

function closing(source: ImageRows, rows: Iterator<Uint8Array>): Iterator<Uint8Array> {
  return {
    next(): IteratorResult<Uint8Array> {
      try {
        return rows.next();
      } catch (error) {
        source.close();
        throw error;
      }
    },
    return(): IteratorResult<Uint8Array> {
      source.close();
      return { done: true, value: undefined };
    },
  };
}

function sampleRows(
  source: ImageRows,
  { width, components, bitsPerComponent }: Layout,
  decode: readonly number[],
): Iterator<Uint8Array> {
  const table = Float64Array.from(decode);
  const direct =
    bitsPerComponent === BITS_PER_BYTE && decode.every((value, index) => value === index % 2);
  const count = width * components;
  return {
    next(): IteratorResult<Uint8Array> {
      const row = source.next();
      if (row === undefined) return { done: true, value: undefined };
      const value = direct ? row : unpackRow(row, 0, count, bitsPerComponent, components, table);
      return { done: false, value };
    },
  };
}

function readSpace(
  document: CosDocument,
  dictionary: PdfDictionary,
  resources: PdfDictionary | undefined,
): ColorSpace | undefined {
  const entry = dictionary.entries.get('ColorSpace');
  if (entry === undefined) return undefined;
  const resolution = resolveColorSpace(document, resources, entry);
  return resolution.kind === 'supported' ? resolution.space : undefined;
}

function deviceKind(declared: ColorSpace): DeviceKind | undefined {
  const space = withoutIccIdentity(declared);
  if (space.kind === 'gray' || space.kind === 'rgb') return space.kind;
  if (space.kind === 'cmyk' && !space.direct) return space.kind;
  return undefined;
}
