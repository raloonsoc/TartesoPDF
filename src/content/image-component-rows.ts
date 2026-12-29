import type { CosDocument } from '../cos/document.ts';
import type { PdfStream } from '../cos/objects.ts';
import { MAX_DECODED_STREAM_BYTES } from '../cos/stream-data.ts';
import { ImageError } from '../images/image-error.ts';
import type { ImageExtent } from '../images/image-extent.ts';
import { decodeJpeg, type JpegImage } from '../images/jpeg.ts';
import { completeTruncatedRows, unpackSamples, unpackWideSamples } from '../images/samples.ts';
import { readImageData } from './image-samples.ts';

const MAX_COMPONENT_VALUE = 255;

export type ComponentRows = {
  readonly width: number;
  readonly height: number;
  readonly extent?: ImageExtent | undefined;
  readonly validRows: number;
  rows(): Iterator<Uint8Array>;
  readonly problem?: string | undefined;
  readonly averaged?: (halvings: number) => ComponentRows | undefined;
  readonly isSaturated?: () => boolean;
};

export type SampleRows = {
  readonly width: number;
  readonly height: number;
  readonly extent?: ImageExtent | undefined;
  readonly maxSample: number;
  readonly validRows: number;
  readonly problem?: string | undefined;
  rows(): Iterator<Uint8Array | Uint16Array>;
};

const BYTE_BITS = 8;
const WIDE_BITS = 16;
const MAX_WIDE_SAMPLE = 65_535;

export type ComponentRowsOptions = {
  readonly width: number;
  readonly height: number;
  readonly components: number;
  readonly bitsPerComponent: number;
  readonly decode: readonly number[];
};

export function createComponentRows(
  document: CosDocument,
  stream: PdfStream,
  options: ComponentRowsOptions,
  reducible: boolean,
): ComponentRows {
  const streamData = readImageData(document, stream, options.width, options.height);
  if (streamData.kind === 'dct') {
    const jpeg = decodeJpeg(streamData.data, streamData.colorTransform, { reducible });
    if (jpeg.sourceWidth !== options.width || jpeg.sourceHeight !== options.height) {
      throw new ImageError(
        `El JPEG mide ${jpeg.sourceWidth} × ${jpeg.sourceHeight} y la imagen declara ${options.width} × ${options.height}`,
      );
    }
    if (jpeg.components !== options.components) {
      throw new ImageError(
        `El JPEG tiene ${jpeg.components} componentes y el espacio de color espera ${options.components}`,
      );
    }
    return jpegComponentRows(jpeg, options);
  }
  const { data, rows } = completeRows(document, streamData, options);
  const samples = unpackSamples(data, {
    width: options.width,
    height: options.height,
    bitsPerComponent: options.bitsPerComponent,
    components: options.components,
    decode: options.decode,
  });
  const { width, height } = options;
  return {
    width,
    height,
    validRows: rows,
    rows: () => samples.rows(),
    problem: streamData.problem,
    isSaturated: () => rows === height && isSaturated(data, options),
  };
}

function isSaturated(
  data: Uint8Array,
  { width, height, components, bitsPerComponent, decode }: ComponentRowsOptions,
): boolean {
  if (bitsPerComponent !== BYTE_BITS || !isIdentityDecode(decode)) return false;
  const samples = data.subarray(0, width * height * components);
  if (samples.length < width * height * components || samples[0] !== MAX_COMPONENT_VALUE) {
    return false;
  }
  return Buffer.compare(samples.subarray(1), samples.subarray(0, -1)) === 0;
}

function jpegComponentRows(jpeg: JpegImage, options: ComponentRowsOptions): ComponentRows {
  const { width, height, extent } = jpeg;
  return {
    width,
    height,
    extent,
    validRows: height,
    rows: () => applyDecodeToRows(jpeg.rows(), { ...options, width }),
    averaged: (halvings) => {
      const reduced = jpeg.averaged(halvings);
      return reduced === undefined ? undefined : jpegComponentRows(reduced, options);
    },
  };
}

function completeRows(
  document: CosDocument,
  stream: { readonly data: Uint8Array; readonly damaged: boolean },
  { width, height, components, bitsPerComponent }: Omit<ComponentRowsOptions, 'decode'>,
): { readonly data: Uint8Array; readonly rows: number } {
  if (!stream.damaged) return { data: stream.data, rows: height };
  const complete = completeTruncatedRows(
    stream.data,
    width,
    height,
    components,
    bitsPerComponent,
    MAX_DECODED_STREAM_BYTES,
  );
  document.chargeWork(complete.data.length);
  return complete;
}

export function createSampleRows(
  document: CosDocument,
  stream: PdfStream,
  options: Omit<ComponentRowsOptions, 'decode'>,
  reducible: boolean,
): SampleRows {
  const { width, height, components, bitsPerComponent } = options;
  if (bitsPerComponent === WIDE_BITS) {
    const streamData = readImageData(document, stream, width, height);
    if (streamData.kind !== 'dct') {
      const { data, rows } = completeRows(document, streamData, options);
      const samples = unpackWideSamples(data, width, height, components);
      const { problem } = streamData;
      return {
        width,
        height,
        maxSample: MAX_WIDE_SAMPLE,
        validRows: rows,
        problem,
        rows: () => samples.rows(),
      };
    }
  }
  const decode = Array.from({ length: components * 2 }, (_, index) => index % 2);
  const bytes = createComponentRows(document, stream, { ...options, decode }, reducible);
  return { ...bytes, maxSample: MAX_COMPONENT_VALUE };
}

function applyDecodeToRows(
  rows: Iterator<Uint8Array>,
  options: ComponentRowsOptions,
): Iterator<Uint8Array> {
  const { width, components, decode } = options;
  if (isIdentityDecode(decode)) return rows;
  return {
    next(): IteratorResult<Uint8Array> {
      const next = rows.next();
      if (next.done) return { done: true, value: undefined };
      const input = next.value;
      if (input.length < width * components) {
        throw new ImageError('Una fila de imagen tiene menos componentes de los declarados');
      }
      const output = new Uint8Array(width * components);
      for (let index = 0; index < output.length; index++) {
        const component = index % components;
        const normalized = (input[index] ?? 0) / MAX_COMPONENT_VALUE;
        const low = decode[component * 2] ?? 0;
        const high = decode[component * 2 + 1] ?? 1;
        const value = clamp01(low + normalized * (high - low));
        output[index] = Math.round(value * MAX_COMPONENT_VALUE);
      }
      return { done: false, value: output };
    },
  };
}

function isIdentityDecode(decode: readonly number[]): boolean {
  return decode.every((value, index) => value === index % 2);
}

function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}
