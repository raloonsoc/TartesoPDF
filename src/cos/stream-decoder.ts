import { ascii85End, decodeAscii85 } from '../filters/ascii85.ts';
import { asciiHexEnd, decodeAsciiHex } from '../filters/ascii-hex.ts';
import { FilterDamageError, FilterError, FilterLimitError } from '../filters/filter-error.ts';
import { decodeFlate, flateEnd } from '../filters/flate.ts';
import { decodeLzw, type EarlyChange, lzwEnd } from '../filters/lzw.ts';
import { type PredictorParameters, undoPredictor } from '../filters/predictor.ts';
import { decodeRunLength, runLengthEnd } from '../filters/run-length.ts';
import { readParameter, type Resolve } from './filter-parameters.ts';
import { type EncodedImageStream, type FilterInput, IMAGE_FILTERS } from './image-filters.ts';
import type { PdfDictionary } from './objects.ts';
import { PdfError, PdfStreamLimitError, PdfUnrecoverableError } from './pdf-error.ts';

export const MAX_FILTERS = 8;
const DEFAULT_PREDICTOR = 1;
const DEFAULT_COLORS = 1;
const DEFAULT_BITS_PER_COMPONENT = 8;
const DEFAULT_COLUMNS = 1;
const DEFAULT_EARLY_CHANGE = 1;

export type DecodedImageStream =
  EncodedImageStream | { readonly kind: 'decoded'; readonly data: Uint8Array };

type ByteFilter = {
  readonly predicted?: boolean;
  decode(input: FilterInput): Uint8Array;
  end(input: FilterInput): number | undefined;
};

const BYTE_FILTERS: ReadonlyMap<string, ByteFilter> = new Map<string, ByteFilter>([
  [
    'ASCIIHexDecode',
    {
      decode: ({ data, maxBytes }) => decodeAsciiHex(data, maxBytes),
      end: ({ data }) => asciiHexEnd(data),
    },
  ],
  [
    'ASCII85Decode',
    {
      decode: ({ data, maxBytes }) => decodeAscii85(data, maxBytes),
      end: ({ data }) => ascii85End(data),
    },
  ],
  [
    'RunLengthDecode',
    {
      decode: ({ data, maxBytes }) => decodeRunLength(data, maxBytes),
      end: ({ data }) => runLengthEnd(data),
    },
  ],
  [
    'FlateDecode',
    {
      predicted: true,
      decode: ({ data, maxBytes, salvage, work }) => decodeFlate(data, maxBytes, salvage, work),
      end: ({ data, maxBytes }) => flateEnd(data, maxBytes),
    },
  ],
  [
    'LZWDecode',
    {
      predicted: true,
      decode: (input) => decodeLzw(input.data, input.maxBytes, readEarlyChange(input)),
      end: (input) => lzwEnd(input.data, input.maxBytes, readEarlyChange(input)),
    },
  ],
]);

const FILTER_ABBREVIATIONS: ReadonlyMap<string, string> = new Map([
  ['AHx', 'ASCIIHexDecode'],
  ['A85', 'ASCII85Decode'],
  ['LZW', 'LZWDecode'],
  ['Fl', 'FlateDecode'],
  ['RL', 'RunLengthDecode'],
  ['CCF', 'CCITTFaxDecode'],
  ['DCT', 'DCTDecode'],
]);

type ByteCharge = (bytes: number) => number;

type DecodeHooks = {
  readonly charge?: ByteCharge | undefined;
  readonly onDamage?: ((message: string) => void) | undefined;
  readonly work?: ((units: number) => void) | undefined;
};

export function decodeStream(
  data: Uint8Array,
  dictionary: PdfDictionary,
  resolve: Resolve,
  maxBytes: number,
  allowCrypt = false,
  hooks: DecodeHooks = {},
): Uint8Array {
  const result = decodeStreamInternal(
    data,
    dictionary,
    resolve,
    maxBytes,
    allowCrypt,
    false,
    hooks,
  );
  return result.data;
}

export function decodeStreamForImage(
  data: Uint8Array,
  dictionary: PdfDictionary,
  resolve: Resolve,
  maxBytes: number,
  allowCrypt = false,
  hooks: DecodeHooks = {},
): DecodedImageStream {
  const result = decodeStreamInternal(data, dictionary, resolve, maxBytes, allowCrypt, true, hooks);
  if (result.kind !== 'data') return result;
  return { kind: 'decoded', data: result.data };
}

function decodeStreamInternal(
  data: Uint8Array,
  dictionary: PdfDictionary,
  resolve: Resolve,
  maxBytes: number,
  allowCrypt: boolean,
  stopAtImage: boolean,
  { charge, onDamage, work }: DecodeHooks,
): { readonly kind: 'data'; readonly data: Uint8Array } | EncodedImageStream {
  const filter = resolve(dictionary.entries.get('Filter') ?? null);
  const filters =
    filter === null
      ? []
      : typeof filter === 'object' && filter.kind === 'array'
        ? filter.items
        : [filter];
  if (filters.length > MAX_FILTERS)
    throw new PdfUnrecoverableError('Tope de filtros por stream superado');

  const parameters = resolve(dictionary.entries.get('DecodeParms') ?? null);
  const parameterList =
    typeof parameters === 'object' && parameters?.kind === 'array' ? parameters.items : undefined;
  if (parameterList !== undefined && parameterList.length !== filters.length) {
    throw new PdfError('/DecodeParms debe tener una entrada por filtro');
  }
  if (parameterList === undefined && parameters !== null && filters.length !== 1) {
    throw new PdfError('Se esperaba un array en /DecodeParms');
  }

  let output = data;
  let charged = false;
  let stageLimit = maxBytes;
  for (const [index, item] of filters.entries()) {
    const nameObject = resolve(item);
    if (typeof nameObject !== 'object' || nameObject?.kind !== 'name') {
      throw new PdfError('Se esperaba un nombre de filtro en /Filter');
    }
    const name = fullFilterName(nameObject.value);
    if (name === 'Crypt' && allowCrypt) continue;
    const imageFilter = stopAtImage ? IMAGE_FILTERS.get(name) : undefined;
    if (imageFilter !== undefined && index !== filters.length - 1) {
      throw new PdfError(`${name} debe ser el último filtro del stream`);
    }
    const byteFilter = BYTE_FILTERS.get(name);
    if (imageFilter === undefined && byteFilter === undefined) {
      throw new PdfError(`filtro no admitido: /${name}`);
    }
    const options =
      parameterList === undefined ? parameters : resolve(parameterList[index] ?? null);
    if (options !== null && (typeof options !== 'object' || options.kind !== 'dictionary')) {
      throw new PdfError('Se esperaba un diccionario o null en /DecodeParms');
    }
    const salvage = onDamage !== undefined;
    const input = { data: output, options, resolve, maxBytes: stageLimit, salvage, work };
    if (imageFilter !== undefined) {
      checkSize(output.length, stageLimit);
      if (!charged) charge?.(output.length);
      return imageFilter.decode(input);
    }
    if (byteFilter === undefined) continue;
    checkSize(1, stageLimit);
    output = runFilter(byteFilter, input, { charge, onDamage });
    if (charge !== undefined) stageLimit = Math.min(maxBytes, charge(output.length));
    charged = true;
  }
  checkSize(output.length, maxBytes);
  if (!charged) charge?.(output.length);
  return { kind: 'data', data: output };
}

export function canFindEncodedEnd(filterName: string): boolean {
  return endFinder(filterName) !== undefined;
}

export function findEncodedEnd(
  data: Uint8Array,
  filterName: string,
  options: PdfDictionary | null,
  resolve: Resolve,
  maxBytes: number,
): number | undefined {
  const filter = endFinder(filterName);
  if (filter === undefined) return undefined;
  try {
    return filter.end({ data, options, resolve, maxBytes, salvage: false });
  } catch (cause) {
    if (cause instanceof FilterError || cause instanceof PdfError) return undefined;
    throw cause;
  }
}

function endFinder(filterName: string): Pick<ByteFilter, 'end'> | undefined {
  const name = fullFilterName(filterName);
  return BYTE_FILTERS.get(name) ?? IMAGE_FILTERS.get(name);
}

export function fullFilterName(name: string): string {
  return FILTER_ABBREVIATIONS.get(name) ?? name;
}

function runFilter(
  filter: ByteFilter,
  input: FilterInput,
  { charge, onDamage }: DecodeHooks,
): Uint8Array {
  let damaged = false;
  const output = asPdfError(() => {
    try {
      return filter.decode(input);
    } catch (cause) {
      if (!(cause instanceof FilterError) || cause instanceof FilterLimitError) throw cause;
      if (cause instanceof FilterDamageError && onDamage !== undefined) {
        damaged = true;
        onDamage(cause.message);
        return cause.salvaged;
      }
      charge?.(cause.decodedBytes);
      if (!(cause instanceof FilterDamageError)) throw cause;
      throw new FilterError(cause.message, { cause: cause.cause });
    }
  });
  if (filter.predicted !== true) return output;
  try {
    return asPdfError(() => applyPredictor(output, input, damaged));
  } catch (error) {
    charge?.(output.length);
    throw error;
  }
}

function asPdfError(run: () => Uint8Array): Uint8Array {
  try {
    return run();
  } catch (cause) {
    if (!(cause instanceof FilterError)) throw cause;
    if (cause instanceof FilterLimitError) {
      throw new PdfStreamLimitError(cause.message, undefined, { cause });
    }
    throw new PdfError(cause.message, undefined, { cause });
  }
}

function applyPredictor(
  data: Uint8Array,
  { options, resolve }: FilterInput,
  damaged: boolean,
): Uint8Array {
  return undoPredictor(data, readPredictorParameters(options, resolve), damaged);
}

export function readPredictorParameters(
  options: PdfDictionary | null,
  resolve: Resolve,
): PredictorParameters {
  return {
    predictor: readParameter(options, 'Predictor', DEFAULT_PREDICTOR, resolve),
    colors: readParameter(options, 'Colors', DEFAULT_COLORS, resolve),
    bitsPerComponent: readParameter(
      options,
      'BitsPerComponent',
      DEFAULT_BITS_PER_COMPONENT,
      resolve,
    ),
    columns: readParameter(options, 'Columns', DEFAULT_COLUMNS, resolve),
  };
}

function readEarlyChange({ options, resolve }: FilterInput): EarlyChange {
  const value = readParameter(options, 'EarlyChange', DEFAULT_EARLY_CHANGE, resolve);
  if (value !== 0 && value !== 1) throw new PdfError('Se esperaba 0 o 1 en /EarlyChange');
  return value;
}

function checkSize(length: number, maxBytes: number): void {
  if (length > maxBytes) {
    throw new PdfStreamLimitError(`El stream supera el tope de ${maxBytes} bytes`);
  }
}
