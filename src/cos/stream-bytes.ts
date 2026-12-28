import { FilterError } from '../filters/filter-error.ts';
import { OutputBuffer } from '../filters/output-buffer.ts';
import { planPredictor, type PredictorPlan } from '../filters/predictor.ts';
import { type ByteSource, createRowSource, type RowSource } from '../filters/predictor-rows.ts';
import {
  createAscii85Chunks,
  createAsciiHexChunks,
  type TextChunks,
} from '../filters/text-chunks.ts';
import { openVerifiedInflate } from '../filters/verified-inflate.ts';
import type { CosDocument, PacedStream } from './document.ts';
import type { PdfObject, PdfStream } from './objects.ts';
import { PdfError, PdfStreamLimitError } from './pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES } from './stream-data.ts';
import { fullFilterName, MAX_FILTERS, readPredictorParameters } from './stream-decoder.ts';

export const MAX_STREAMED_BYTES = 2 ** 30;
const MAX_PREDICTOR_ROW_BYTES = 16 * 1024 * 1024;

export type StreamBytes = ByteSource & {
  close(): void;
  fault(): string | undefined;
  report(message: string): void;
};

type TextFilter = (input: ByteSource) => TextChunks;

type Encoding = {
  readonly text: readonly TextFilter[];
  readonly compressed: boolean;
  readonly plan: PredictorPlan | undefined;
};

type OpenBytes = ByteSource & {
  close(): void;
};

const TEXT_FILTERS: ReadonlyMap<string, TextFilter> = new Map([
  ['ASCIIHexDecode', createAsciiHexChunks],
  ['ASCII85Decode', createAscii85Chunks],
]);
const TEXT_CHUNK_BYTES = 256 * 1024;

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
  const decrypted = document.decryptsCryptFilter && names[0] === 'Crypt';
  if (decrypted) names.shift();
  const compressed = names.at(-1) === 'FlateDecode';
  const text: TextFilter[] = [];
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
  { data, pace, announce, reportDamage }: PacedStream,
  { text, compressed, plan }: Encoding,
): StreamBytes {
  announce(data.length);
  let announced = data.length;
  const layers: TextChunks[] = [];
  const decodedText = (kept: TextChunks[]): ByteSource =>
    text.reduce<ByteSource>((input, create) => {
      const layer = create(input);
      kept.push(layer);
      return {
        read(target) {
          const length = layer.read(target);
          pace(length);
          return length;
        },
      };
    }, openBytes(data));
  const whole = (): Uint8Array => {
    if (text.length === 0) return data;
    const output = new OutputBuffer('ASCII', MAX_DECODED_STREAM_BYTES, data.length);
    const source = decodedText([]);
    const chunk = new Uint8Array(TEXT_CHUNK_BYTES);
    for (let length = source.read(chunk); length > 0; length = source.read(chunk)) {
      output.append(chunk.subarray(0, length));
    }
    return output.finish();
  };
  const binary = decodedText(layers);
  const inflate = compressed
    ? asPdfFailure(() =>
        openVerifiedInflate({ read: (target) => binary.read(target), whole }, () => pace(0)),
      )
    : undefined;
  const bytes = inflate ?? binary;
  const rows = plan === undefined ? undefined : createRowSource(bytes, plan.rowBytes, plan);
  const source = rows === undefined ? bytes : rowBytesSource(rows);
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
      if (total > announced) {
        announce(total - announced);
        announced = total;
      }
      pace(length);
      return length;
    },
    close: () => inflate?.close(),
    fault: () =>
      layers.map((layer) => layer.fault()).find((message) => message !== undefined) ??
      inflate?.fault() ??
      rows?.fault?.(),
    report: (message) => reportDamage?.(message),
  };
}

function rowBytesSource(rows: RowSource): ByteSource {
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
