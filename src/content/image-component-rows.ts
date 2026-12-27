import type { CosDocument } from '../cos/document.ts';
import type { PdfStream } from '../cos/objects.ts';
import { ImageError } from '../images/image-error.ts';
import { decodeJpeg } from '../images/jpeg.ts';
import { unpackSamples, unpackWideSamples } from '../images/samples.ts';
import { readImageData } from './image-samples.ts';

const MAX_COMPONENT_VALUE = 255;

export type ComponentRows = {
  rows(): Iterator<Uint8Array>;
  readonly problem?: string | undefined;
};

export type SampleRows = {
  readonly maxSample: number;
  readonly problem?: string | undefined;
  rows(): Iterator<Uint8Array | Uint16Array>;
};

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
): ComponentRows {
  const streamData = readImageData(document, stream, options.width, options.height);
  if (streamData.kind === 'dct') {
    const jpeg = decodeJpeg(streamData.data, streamData.colorTransform);
    if (jpeg.width !== options.width || jpeg.height !== options.height) {
      throw new ImageError(
        `El JPEG mide ${jpeg.width} × ${jpeg.height} y la imagen declara ${options.width} × ${options.height}`,
      );
    }
    if (jpeg.components !== options.components) {
      throw new ImageError(
        `El JPEG tiene ${jpeg.components} componentes y el espacio de color espera ${options.components}`,
      );
    }
    return {
      rows: () => applyDecodeToRows(jpeg.rows(), options),
    };
  }
  const samples = unpackSamples(streamData.data, {
    width: options.width,
    height: options.height,
    bitsPerComponent: options.bitsPerComponent,
    components: options.components,
    decode: options.decode,
  });
  return { rows: () => samples.rows(), problem: streamData.problem };
}

export function createSampleRows(
  document: CosDocument,
  stream: PdfStream,
  options: Omit<ComponentRowsOptions, 'decode'>,
): SampleRows {
  const { width, height, components, bitsPerComponent } = options;
  if (bitsPerComponent === WIDE_BITS) {
    const streamData = readImageData(document, stream, width, height);
    if (streamData.kind !== 'dct') {
      const samples = unpackWideSamples(streamData.data, width, height, components);
      const { problem } = streamData;
      return { maxSample: MAX_WIDE_SAMPLE, problem, rows: () => samples.rows() };
    }
  }
  const decode = Array.from({ length: components * 2 }, (_, index) => index % 2);
  const bytes = createComponentRows(document, stream, { ...options, decode });
  return { maxSample: MAX_COMPONENT_VALUE, problem: bytes.problem, rows: () => bytes.rows() };
}

function applyDecodeToRows(
  rows: Iterator<Uint8Array>,
  options: ComponentRowsOptions,
): Iterator<Uint8Array> {
  const { width, components, decode } = options;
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

function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}
