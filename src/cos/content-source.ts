import { FilterError } from '../filters/filter-error.ts';
import { createInflateChunks } from '../filters/inflate-chunks.ts';
import { openInflateStream } from '../filters/inflate-stream.ts';
import type { ByteSource } from '../filters/predictor-rows.ts';
import type { CosDocument, PacedStream } from './document.ts';
import type { PdfObject, PdfStream } from './objects.ts';
import { PdfError } from './pdf-error.ts';
import { decodeStream, fullFilterName, readPredictorParameters } from './stream-decoder.ts';
import { MAX_DECODED_STREAM_BYTES } from './stream-data.ts';
import { planPredictor } from '../filters/predictor.ts';

const THREADLESS_ENCODED_BYTES = 32 * 1024;
const STREAM_OPEN_WORK = 4096;

export type ContentSource = ByteSource & {
  close(): void;
};

type FilterPlan = {
  readonly wholeFilters: readonly PdfObject[];
  readonly wholeParameters: readonly PdfObject[];
  readonly inflates: boolean;
};

export function openContentSource(document: CosDocument, stream: PdfStream): ContentSource {
  const plan = planFilters(document, stream);
  const paced = document.readPacedStream(stream);
  const data = decodeWholeFilters(document, plan, paced);
  const pace = (units: number): void => paced.pace(units);
  pace(STREAM_OPEN_WORK);
  if (!plan.inflates) return bytesSource(data, pace);
  const inflated =
    data.length <= THREADLESS_ENCODED_BYTES
      ? { ...createInflateChunks(data, () => pace(0)), close() {} }
      : asPdfFailure(() => openInflateStream(data, () => pace(0)));
  return {
    read(target) {
      const length = asPdfFailure(() => inflated.read(target));
      pace(length);
      if (length === 0 && inflated.damaged()) {
        throw new PdfError('El content stream está dañado; se usa lo que se pudo leer');
      }
      return length;
    },
    close: () => inflated.close(),
  };
}

export function bytesSource(data: Uint8Array, pace: (units: number) => void): ContentSource {
  let position = 0;
  return {
    read(target) {
      const part = data.subarray(position, position + target.length);
      pace(part.length);
      target.set(part);
      position += part.length;
      return part.length;
    },
    close() {},
  };
}

function planFilters(document: CosDocument, stream: PdfStream): FilterPlan {
  const list = (key: string): readonly PdfObject[] => {
    const value = document.resolve(stream.dictionary.entries.get(key) ?? null);
    if (value === null) return [];
    if (typeof value === 'object' && value.kind === 'array') return value.items;
    return [value];
  };
  const filters = list('Filter');
  const parameters = list('DecodeParms');
  const last = document.resolve(filters[filters.length - 1] ?? null);
  const inflates =
    typeof last === 'object' &&
    last?.kind === 'name' &&
    fullFilterName(last.value) === 'FlateDecode' &&
    !asksForPredictor(document, parameters[filters.length - 1] ?? null);
  const whole = inflates ? filters.length - 1 : filters.length;
  return {
    wholeFilters: filters.slice(0, whole),
    wholeParameters: Array.from({ length: whole }, (_, index) => parameters[index] ?? null),
    inflates,
  };
}

function asksForPredictor(document: CosDocument, entry: PdfObject): boolean {
  const options = document.resolve(entry);
  if (options === null || typeof options !== 'object' || options.kind !== 'dictionary')
    return false;
  const parameters = readPredictorParameters(options, (object) => document.resolve(object));
  return asPdfFailure(() => planPredictor(parameters)) !== undefined;
}

function decodeWholeFilters(
  document: CosDocument,
  { wholeFilters, wholeParameters }: FilterPlan,
  { data, pace, reportDamage }: PacedStream,
): Uint8Array {
  if (wholeFilters.length === 0) return data;
  const entries = new Map<string, PdfObject>([
    ['Filter', { kind: 'array', items: wholeFilters }],
    ['DecodeParms', { kind: 'array', items: wholeParameters }],
  ]);
  return decodeStream(
    data,
    { kind: 'dictionary', entries },
    (object) => document.resolve(object),
    MAX_DECODED_STREAM_BYTES,
    true,
    { onDamage: reportDamage, work: pace },
  );
}

function asPdfFailure<Value>(task: () => Value): Value {
  try {
    return task();
  } catch (error) {
    if (!(error instanceof FilterError)) throw error;
    throw new PdfError(`No se pudo descomprimir el contenido: ${error.message}`, undefined, {
      cause: error,
    });
  }
}
