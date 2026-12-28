import { FilterError } from '../filters/filter-error.ts';
import { openInflateStream } from '../filters/inflate-stream.ts';
import { planPredictor, type PredictorPlan } from '../filters/predictor.ts';
import { type ByteSource, createRowSource } from '../filters/predictor-rows.ts';
import type { CosDocument, PacedStream } from './document.ts';
import type { PdfObject, PdfStream } from './objects.ts';
import { PdfError, PdfStreamLimitError } from './pdf-error.ts';
import { fullFilterName, readPredictorParameters } from './stream-decoder.ts';

export const MAX_STREAMED_IMAGE_BYTES = 2 ** 33;

export type ImageRows = {
  next(): Uint8Array | undefined;
  close(): void;
};

export type ImageRowLayout = {
  readonly rowBytes: number;
  readonly height: number;
};

type Encoding = {
  readonly compressed: boolean;
  readonly plan: PredictorPlan | undefined;
};

type OpenBytes = ByteSource & {
  close(): void;
};

export function findImageRows(
  document: CosDocument,
  stream: PdfStream,
  { rowBytes, height }: ImageRowLayout,
): (() => ImageRows) | undefined {
  const encoding = readEncoding(document, stream, rowBytes);
  if (encoding === undefined) return undefined;
  const total = rowBytes * height;
  if (!Number.isSafeInteger(total) || total > MAX_STREAMED_IMAGE_BYTES) {
    throw new PdfStreamLimitError(
      `La imagen supera el tope de ${MAX_STREAMED_IMAGE_BYTES} bytes descomprimidos por filas`,
    );
  }
  return () => openRows(document.readPacedStream(stream), encoding, rowBytes, height);
}

function readEncoding(
  document: CosDocument,
  stream: PdfStream,
  rowBytes: number,
): Encoding | undefined {
  const resolve = (object: PdfObject) => document.resolve(object);
  const single = (object: PdfObject): PdfObject => {
    const value = resolve(object);
    if (typeof value !== 'object' || value?.kind !== 'array') return value;
    return value.items.length > 1 ? value : resolve(value.items[0] ?? null);
  };
  const filter = single(stream.dictionary.entries.get('Filter') ?? null);
  if (filter === null) return { compressed: false, plan: undefined };
  if (typeof filter !== 'object' || filter.kind !== 'name') return undefined;
  if (fullFilterName(filter.value) !== 'FlateDecode') return undefined;
  const options = single(stream.dictionary.entries.get('DecodeParms') ?? null);
  if (options === null) return { compressed: true, plan: undefined };
  if (typeof options !== 'object' || options.kind !== 'dictionary') return undefined;
  try {
    const plan = planPredictor(readPredictorParameters(options, resolve));
    if (plan !== undefined && plan.rowBytes !== rowBytes) return undefined;
    return { compressed: true, plan };
  } catch (error) {
    if (error instanceof FilterError || error instanceof PdfError) return undefined;
    throw error;
  }
}

function openRows(
  { data, pace, announce, reportDamage }: PacedStream,
  { compressed, plan }: Encoding,
  rowBytes: number,
  height: number,
): ImageRows {
  announce(rowBytes * height);
  const bytes = compressed
    ? asPdfFailure(() => openInflateStream(data, () => pace(0)))
    : openBytes(data);
  const rows = createRowSource(bytes, rowBytes, plan);
  let count = 0;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    bytes.close();
  };
  return {
    close,
    next() {
      if (closed) return undefined;
      pace(rowBytes);
      const row = asPdfFailure(() => rows.next(), close);
      if (row === undefined) {
        close();
        reportDamage?.('El stream de la imagen está truncado o dañado');
        return undefined;
      }
      count += 1;
      if (count === height) close();
      return row;
    },
  };
}

function asPdfFailure<Value>(task: () => Value, release?: () => void): Value {
  try {
    return task();
  } catch (error) {
    release?.();
    if (!(error instanceof FilterError)) throw error;
    throw new PdfError(`No se pudo descomprimir la imagen: ${error.message}`, undefined, {
      cause: error,
    });
  }
}

function openBytes(data: Uint8Array): OpenBytes {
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
