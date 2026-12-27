import { jpegEnd } from '../filters/jpeg-end.ts';
import { readFlag, readParameter, type Resolve } from './filter-parameters.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { PdfError } from './pdf-error.ts';

const DEFAULT_CCITT_COLUMNS = 1728;

type DctStream = {
  readonly kind: 'dct';
  readonly data: Uint8Array;
  readonly colorTransform: 0 | 1 | undefined;
};

type CcittStreamParameters = {
  readonly k: number;
  readonly endOfLine: boolean;
  readonly encodedByteAlign: boolean;
  readonly columns: number;
  readonly rows: number;
  readonly endOfBlock: boolean;
  readonly blackIs1: boolean;
};

type CcittStream = {
  readonly kind: 'ccitt';
  readonly data: Uint8Array;
  readonly parameters: CcittStreamParameters;
};

type Jbig2Stream = {
  readonly kind: 'jbig2';
  readonly data: Uint8Array;
  readonly globals: PdfObject;
};

type JpxStream = {
  readonly kind: 'jpx';
  readonly data: Uint8Array;
};

export type EncodedImageStream = DctStream | CcittStream | Jbig2Stream | JpxStream;

export type FilterInput = {
  readonly data: Uint8Array;
  readonly options: PdfDictionary | null;
  readonly resolve: Resolve;
  readonly maxBytes: number;
  readonly salvage: boolean;
  readonly work?: ((units: number) => void) | undefined;
};

type ImageFilter = {
  decode(input: FilterInput): EncodedImageStream;
  end(input: FilterInput): number | undefined;
};

export const IMAGE_FILTERS: ReadonlyMap<string, ImageFilter> = new Map<string, ImageFilter>([
  ['DCTDecode', { decode: readDct, end: ({ data }) => jpegEnd(data) }],
  [
    'CCITTFaxDecode',
    {
      decode: ({ data, options, resolve }) => ({
        kind: 'ccitt',
        data,
        parameters: readCcittParameters(options, resolve),
      }),
      end: () => undefined,
    },
  ],
  [
    'JBIG2Decode',
    {
      decode: ({ data, options }) => ({
        kind: 'jbig2',
        data,
        globals: options?.entries.get('JBIG2Globals') ?? null,
      }),
      end: () => undefined,
    },
  ],
  ['JPXDecode', { decode: ({ data }) => ({ kind: 'jpx', data }), end: () => undefined }],
]);

export function readCcittParameters(
  options: PdfDictionary | null,
  resolve: Resolve,
): CcittStreamParameters {
  return {
    k: readParameter(options, 'K', 0, resolve),
    endOfLine: readFlag(options, 'EndOfLine', false, resolve),
    encodedByteAlign: readFlag(options, 'EncodedByteAlign', false, resolve),
    columns: readParameter(options, 'Columns', DEFAULT_CCITT_COLUMNS, resolve),
    rows: readParameter(options, 'Rows', 0, resolve),
    endOfBlock: readFlag(options, 'EndOfBlock', true, resolve),
    blackIs1: readFlag(options, 'BlackIs1', false, resolve),
  };
}

function readDct({ data, options, resolve }: FilterInput): DctStream {
  const transform = resolve(options?.entries.get('ColorTransform') ?? null);
  if (transform !== null && transform !== 0 && transform !== 1) {
    throw new PdfError('Se esperaba 0 o 1 en /ColorTransform de DCTDecode');
  }
  return { kind: 'dct', data, colorTransform: transform ?? undefined };
}
