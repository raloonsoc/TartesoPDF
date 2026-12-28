import { decodeAscii85 } from '../filters/ascii85.ts';
import { decodeAsciiHex } from '../filters/ascii-hex.ts';
import { FilterError } from '../filters/filter-error.ts';
import { openInflateStream } from '../filters/inflate-stream.ts';
import { planPredictor, type PredictorPlan } from '../filters/predictor.ts';
import { type ByteSource, createRowSource } from '../filters/predictor-rows.ts';
import type { CosDocument, PacedStream } from './document.ts';
import type { PdfObject, PdfStream } from './objects.ts';
import { PdfError, PdfStreamLimitError } from './pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES } from './stream-data.ts';
import { fullFilterName, MAX_FILTERS, readPredictorParameters } from './stream-decoder.ts';

export const MAX_STREAMED_BYTES = 2 ** 30;
const MAX_PREDICTOR_ROW_BYTES = 16 * 1024 * 1024;

export type StreamBytes = ByteSource & {
  close(): void;
  report(message: string): void;
};

type TextDecoder = (data: Uint8Array, maxBytes: number) => Uint8Array;

type Encoding = {
  readonly text: readonly TextDecoder[];
  readonly compressed: boolean;
  readonly plan: PredictorPlan | undefined;
};

type OpenBytes = ByteSource & {
  close(): void;
};

const TEXT_FILTERS: ReadonlyMap<string, TextDecoder> = new Map([
  ['ASCIIHexDecode', decodeAsciiHex],
  ['ASCII85Decode', decodeAscii85],
]);

export function findStreamBytes(
  document: CosDocument,
  stream: PdfStream,
): (() => StreamBytes) | undefined {
  const encoding = readEncoding(document, stream);
  if (encoding === undefined) return undefined;
  return () => openStreamBytes(document.readPacedStream(stream), encoding);
}

export function openBytes(data: Uint8Array): OpenBytes {
  let position = 0;
  return {
    read(target) {
      const part = data.subarray(position, position + target.length);
      target.set(part);
      position += part.length;
      return part.length;
    },
    close() {},
  };
}

function readEncoding(document: CosDocument, stream: PdfStream): Encoding | undefined {
  const resolve = (object: PdfObject) => document.resolve(object);
  const list = (object: PdfObject): readonly PdfObject[] => {
    const value = resolve(object);
    if (value === null) return [];
    return typeof value === 'object' && value.kind === 'array' ? value.items : [value];
  };
  const filters = list(stream.dictionary.entries.get('Filter') ?? null);
  if (filters.length > MAX_FILTERS) return undefined;
  const names: string[] = [];
  for (const item of filters) {
    const name = resolve(item);
    if (typeof name !== 'object' || name?.kind !== 'name') return undefined;
    names.push(fullFilterName(name.value));
  }
  const compressed = names.at(-1) === 'FlateDecode';
  const text: TextDecoder[] = [];
  for (const name of compressed ? names.slice(0, -1) : names) {
    const decoder = TEXT_FILTERS.get(name);
    if (decoder === undefined) return undefined;
    text.push(decoder);
  }
  if (!compressed) return { text, compressed, plan: undefined };
  const parameters = list(stream.dictionary.entries.get('DecodeParms') ?? null);
  const options = resolve(parameters[filters.length - 1] ?? null);
  if (options === null) return { text, compressed, plan: undefined };
  if (typeof options !== 'object' || options.kind !== 'dictionary') return undefined;
  try {
    const plan = planPredictor(readPredictorParameters(options, resolve));
    if (plan !== undefined && plan.rowBytes > MAX_PREDICTOR_ROW_BYTES) return undefined;
    return { text, compressed, plan };
  } catch (error) {
    if (error instanceof FilterError || error instanceof PdfError) return undefined;
    throw error;
  }
}

function openStreamBytes(
  { data, pace, reportDamage }: PacedStream,
  { text, compressed, plan }: Encoding,
): StreamBytes {
  const binary = asPdfFailure(() => {
    let decoded: Uint8Array = data;
    for (const decode of text) {
      decoded = decode(decoded, MAX_DECODED_STREAM_BYTES);
      pace(decoded.length);
    }
    return decoded;
  });
  const bytes = compressed
    ? asPdfFailure(() => openInflateStream(binary, () => pace(0)))
    : openBytes(binary);
  const source = plan === undefined ? bytes : predictedBytes(bytes, plan);
  let total = 0;
  return {
    read(target) {
      const length = asPdfFailure(() => source.read(target));
      total += length;
      if (total > MAX_STREAMED_BYTES) {
        throw new PdfStreamLimitError(
          `El stream supera el tope de ${MAX_STREAMED_BYTES} bytes descomprimidos a trozos`,
        );
      }
      pace(length);
      return length;
    },
    close: () => bytes.close(),
    report: (message) => reportDamage?.(message),
  };
}

function predictedBytes(bytes: ByteSource, plan: PredictorPlan): ByteSource {
  const rows = createRowSource(bytes, plan.rowBytes, plan);
  let row: Uint8Array = new Uint8Array(0);
  let offset = 0;
  return {
    read(target) {
      let written = 0;
      while (written < target.length) {
        if (offset === row.length) {
          const next = rows.next();
          if (next === undefined) break;
          row = next;
          offset = 0;
        }
        const length = Math.min(target.length - written, row.length - offset);
        target.set(row.subarray(offset, offset + length), written);
        offset += length;
        written += length;
      }
      return written;
    },
  };
}

function asPdfFailure<Value>(task: () => Value): Value {
  try {
    return task();
  } catch (error) {
    if (!(error instanceof FilterError)) throw error;
    throw new PdfError(`No se pudo descomprimir el stream: ${error.message}`, undefined, {
      cause: error,
    });
  }
}
