import { FilterError, FilterLimitError } from '../filters/filter-error.ts';
import { decodeFlate } from '../filters/flate.ts';
import { undoPredictor } from '../filters/predictor.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { PdfError, PdfStreamLimitError, PdfUnrecoverableError } from './pdf-error.ts';

export const MAX_FILTERS = 8;
const DEFAULT_PREDICTOR = 1;
const DEFAULT_COLORS = 1;
const DEFAULT_BITS_PER_COMPONENT = 8;
const DEFAULT_COLUMNS = 1;

type Resolve = (object: PdfObject) => PdfObject;

type DctStream = {
  readonly kind: 'dct';
  readonly data: Uint8Array;
  readonly colorTransform: 0 | 1 | undefined;
};

export type DecodedImageStream =
  DctStream | { readonly kind: 'decoded'; readonly data: Uint8Array };

export function decodeStream(
  data: Uint8Array,
  dictionary: PdfDictionary,
  resolve: Resolve,
  maxBytes: number,
  allowCrypt = false,
): Uint8Array {
  const result = decodeStreamInternal(data, dictionary, resolve, maxBytes, allowCrypt, false);
  return result.data;
}

export function decodeStreamForImage(
  data: Uint8Array,
  dictionary: PdfDictionary,
  resolve: Resolve,
  maxBytes: number,
  allowCrypt = false,
): DecodedImageStream {
  const result = decodeStreamInternal(data, dictionary, resolve, maxBytes, allowCrypt, true);
  if (result.kind === 'dct') return result;
  return { kind: 'decoded', data: result.data };
}

function decodeStreamInternal(
  data: Uint8Array,
  dictionary: PdfDictionary,
  resolve: Resolve,
  maxBytes: number,
  allowCrypt: boolean,
  stopAtDct: boolean,
): { readonly kind: 'data'; readonly data: Uint8Array } | DctStream {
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
  for (const [index, item] of filters.entries()) {
    const name = resolve(item);
    if (typeof name !== 'object' || name?.kind !== 'name') {
      throw new PdfError('Se esperaba un nombre de filtro en /Filter');
    }
    if (name.value === 'Crypt' && allowCrypt) continue;
    if (name.value === 'DCTDecode' && stopAtDct) {
      if (index !== filters.length - 1) {
        throw new PdfError('DCTDecode debe ser el último filtro del stream');
      }
      const dctOptions =
        parameterList === undefined ? parameters : resolve(parameterList[index] ?? null);
      if (
        dctOptions !== null &&
        (typeof dctOptions !== 'object' || dctOptions.kind !== 'dictionary')
      ) {
        throw new PdfError('Se esperaba un diccionario o null en /DecodeParms');
      }
      checkSize(output.length, maxBytes);
      const transform = resolve(dctOptions?.entries.get('ColorTransform') ?? null);
      if (transform !== null && transform !== 0 && transform !== 1) {
        throw new PdfError('Se esperaba 0 o 1 en /ColorTransform de DCTDecode');
      }
      return { kind: 'dct', data: output, colorTransform: transform ?? undefined };
    }
    if (name.value !== 'FlateDecode') throw new PdfError(`filtro no admitido: /${name.value}`);
    const options =
      parameterList === undefined ? parameters : resolve(parameterList[index] ?? null);
    if (options !== null && (typeof options !== 'object' || options.kind !== 'dictionary')) {
      throw new PdfError('Se esperaba un diccionario o null en /DecodeParms');
    }
    const predictor = {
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
    checkSize(1, maxBytes);
    try {
      output = undoPredictor(decodeFlate(output, maxBytes), predictor);
    } catch (cause) {
      if (!(cause instanceof FilterError)) throw cause;
      if (cause instanceof FilterLimitError) {
        throw new PdfStreamLimitError(cause.message, undefined, { cause });
      }
      throw new PdfError(cause.message, undefined, { cause });
    }
  }
  checkSize(output.length, maxBytes);
  return { kind: 'data', data: output };
}

function readParameter(
  dictionary: PdfDictionary | null,
  key: string,
  defaultValue: number,
  resolve: Resolve,
): number {
  const value = resolve(dictionary?.entries.get(key) ?? null);
  if (value === null) return defaultValue;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new PdfError(`Se esperaba un entero en /${key}`);
  }
  return value;
}

function checkSize(length: number, maxBytes: number): void {
  if (length > maxBytes) {
    throw new PdfStreamLimitError(`El stream supera el tope de ${maxBytes} bytes`);
  }
}
