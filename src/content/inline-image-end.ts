import { isWhitespace } from '../cos/lexer.ts';
import { readCcittParameters } from '../cos/image-filters.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES } from '../cos/stream-data.ts';
import { canFindEncodedEnd, findEncodedEnd, fullFilterName } from '../cos/stream-decoder.ts';
import { decodeCcitt } from '../images/ccitt.ts';
import { ImageError } from '../images/image-error.ts';
import {
  MAX_BITS_PER_COMPONENT,
  MAX_IMAGE_COMPONENTS,
  MAX_DECLARED_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
} from '../images/image-limits.ts';
import { createContentTokenizer, nextContentToken } from './content-tokenizer.ts';
import { isKnownOperator } from './operator-names.ts';

const MAX_MEASURE_BYTES = 1024 * 1024 * 1024;
const MEASURE_SLACK_BYTES = 64 * 1024;
const MAX_ENCODED_EXPANSION = 3;
const UNKNOWN_IMAGE_BYTES = 1024 * 1024;
const DEFAULT_BITS_PER_COMPONENT = 8;
const LOOKAHEAD_BYTES = 256;
const LOOKAHEAD_TOKENS = 16;
const TAIL_BYTES = 512;

const E_BYTE = 0x45;
const I_BYTE = 0x49;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const DELIMITERS: readonly number[] = [0x25, 0x28, 0x29, 0x2f, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d];

export type InlineComponents = (colorSpace: PdfObject) => number | undefined;

export type InlineImageReader = {
  readonly components: InlineComponents;
  readonly charge: ((units: number) => void) | undefined;
  measureBudget: number;
  unvalidatedFrom: number;
};

export function createInlineImageReader(
  components: InlineComponents,
  charge?: (units: number) => void,
): InlineImageReader {
  return { components, charge, measureBudget: MAX_MEASURE_BYTES, unvalidatedFrom: Infinity };
}

type DataExtent = {
  readonly dataStart: number;
  readonly dataEnd: number;
  readonly after: number;
};

export type InlineDataLocation =
  | ({ readonly kind: 'found' } & DataExtent)
  | { readonly kind: 'missing' }
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'exhausted' };

type Measurement =
  | { readonly kind: 'measured'; readonly lengths: readonly (number | undefined)[] }
  | { readonly kind: 'unmeasurable' }
  | { readonly kind: 'damaged' }
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'exhausted' };

export function locateInlineData(
  bytes: Uint8Array,
  separator: number,
  dictionary: PdfDictionary,
  reader: InlineImageReader,
  partial: boolean,
): InlineDataLocation {
  const starts = dataStarts(bytes, separator);
  const measurement = measure(bytes, starts, dictionary, reader, partial);
  if (measurement.kind === 'exhausted' || measurement.kind === 'incomplete') return measurement;
  if (measurement.kind === 'measured') {
    const measured = chooseExtent(bytes, starts, measurement.lengths);
    if (measured !== undefined) return { kind: 'found', ...measured };
    if (partial && !fits(bytes, starts, measurement.lengths)) return { kind: 'incomplete' };
  }
  return searchedExtent(bytes, starts[0] ?? separator, reader, partial);
}

function fits(
  bytes: Uint8Array,
  starts: readonly number[],
  lengths: readonly (number | undefined)[],
): boolean {
  return starts.every((start, index) => start + (lengths[index] ?? 0) + TAIL_BYTES <= bytes.length);
}

function dataStarts(bytes: Uint8Array, separator: number): readonly number[] {
  if (bytes[separator] === CARRIAGE_RETURN && bytes[separator + 1] === LINE_FEED) {
    return [separator + 2, separator + 1];
  }
  return [isWhitespace(bytes[separator] ?? -1) ? separator + 1 : separator];
}

function measure(
  bytes: Uint8Array,
  starts: readonly number[],
  dictionary: PdfDictionary,
  reader: InlineImageReader,
  partial: boolean,
): Measurement {
  const declared = dictionary.entries.get('Length');
  if (isCount(declared)) return { kind: 'measured', lengths: starts.map(() => declared) };
  const filter = dictionary.entries.get('Filter');
  if (filter === undefined) {
    const length = imageBytes(dictionary, reader.components);
    if (length === undefined) return { kind: 'unmeasurable' };
    return { kind: 'measured', lengths: starts.map(() => length) };
  }
  return measureFiltered(bytes, starts, filter, dictionary, reader, partial);
}

function measureFiltered(
  bytes: Uint8Array,
  starts: readonly number[],
  filter: PdfObject,
  dictionary: PdfDictionary,
  reader: InlineImageReader,
  partial: boolean,
): Measurement {
  const name = firstItem(filter);
  if (name === null || typeof name !== 'object' || name.kind !== 'name') {
    return { kind: 'unmeasurable' };
  }
  const fax = fullFilterName(name.value) === 'CCITTFaxDecode';
  const height = dictionary.entries.get('Height');
  const measurable = fax ? isCount(height) : canFindEncodedEnd(name.value);
  if (!measurable) return { kind: 'unmeasurable' };
  const needed =
    imageBytes(dictionary, (space) => reader.components(space) ?? MAX_IMAGE_COMPONENTS) ??
    UNKNOWN_IMAGE_BYTES;
  const limit = Math.min(
    needed * MAX_ENCODED_EXPANSION + MEASURE_SLACK_BYTES,
    MAX_DECODED_STREAM_BYTES,
  );
  if (reader.measureBudget < limit) return { kind: 'exhausted' };
  const parameters = firstItem(dictionary.entries.get('DecodeParms') ?? null);
  const options =
    parameters !== null && typeof parameters === 'object' && parameters.kind === 'dictionary'
      ? parameters
      : null;
  const lengths = starts.map((start) => {
    const data = bytes.subarray(start, start + limit);
    if (fax && isCount(height)) return findFaxEnd(data, options, needed, height, reader.charge);
    return findEncodedEnd(data, name.value, options, (object) => object, limit);
  });
  const damaged = lengths.every((length) => length === undefined);
  if (damaged && partial && (starts[0] ?? 0) + limit > bytes.length) {
    reader.charge?.(bytes.length - (starts[0] ?? 0));
    return { kind: 'incomplete' };
  }
  const measured = damaged ? limit : Math.min(needed, limit);
  reader.measureBudget -= measured;
  reader.charge?.(measured);
  return damaged ? { kind: 'damaged' } : { kind: 'measured', lengths };
}

function findFaxEnd(
  data: Uint8Array,
  options: PdfDictionary | null,
  needed: number,
  height: number,
  chargeWork: InlineImageReader['charge'],
): number | undefined {
  try {
    const parameters = readCcittParameters(options, (object) => object);
    const rows = Math.min(height, Math.ceil(needed / Math.ceil(parameters.columns / 8)));
    const image = decodeCcitt(data, parameters, rows, chargeWork);
    return image.problem === undefined ? image.bytesRead : undefined;
  } catch (cause) {
    if (cause instanceof ImageError || cause instanceof PdfError) return undefined;
    throw cause;
  }
}

function imageBytes(dictionary: PdfDictionary, components: InlineComponents): number | undefined {
  const { entries } = dictionary;
  const width = entries.get('Width');
  const height = entries.get('Height');
  if (!isCount(width) || !isCount(height)) return undefined;
  if (width > MAX_DECLARED_IMAGE_DIMENSION || height > MAX_DECLARED_IMAGE_DIMENSION)
    return undefined;
  if (width * height > MAX_IMAGE_PIXELS) return undefined;
  if (entries.get('ImageMask') === true) return Math.ceil(width / 8) * height;
  const bits = entries.get('BitsPerComponent') ?? DEFAULT_BITS_PER_COMPONENT;
  const count = components(entries.get('ColorSpace') ?? null);
  if (!isCount(bits) || bits > MAX_BITS_PER_COMPONENT || count === undefined) return undefined;
  return Math.ceil((width * count * bits) / 8) * height;
}

function firstItem(value: PdfObject): PdfObject {
  if (value !== null && typeof value === 'object' && value.kind === 'array') {
    return value.items[0] ?? null;
  }
  return value;
}

function chooseExtent(
  bytes: Uint8Array,
  starts: readonly number[],
  lengths: readonly (number | undefined)[],
): DataExtent | undefined {
  let unseparated: DataExtent | undefined;
  for (const [index, dataStart] of starts.entries()) {
    const length = lengths[index];
    if (length === undefined || dataStart + length > bytes.length) continue;
    const dataEnd = dataStart + length;
    const after = endOfImage(bytes, skipWhitespace(bytes, dataEnd));
    if (after === undefined) continue;
    const extent = { dataStart, dataEnd, after };
    if (isWhitespace(bytes[dataEnd] ?? -1)) return extent;
    unseparated ??= extent;
  }
  return unseparated;
}

function searchedExtent(
  bytes: Uint8Array,
  dataStart: number,
  reader: InlineImageReader,
  partial: boolean,
): InlineDataLocation {
  const validate = dataStart < reader.unvalidatedFrom;
  let fallback: DataExtent | undefined;
  let marker = bytes.indexOf(E_BYTE, dataStart);
  while (marker >= 0) {
    const after = endOfImage(bytes, marker);
    const separated = marker === dataStart || isWhitespace(bytes[marker - 1] ?? -1);
    if (after !== undefined && separated) {
      const extent = { dataStart, dataEnd: trimLineEnding(bytes, dataStart, marker), after };
      fallback ??= extent;
      if (!validate) return { kind: 'found', ...fallback };
      if (looksLikeContent(bytes, after)) return { kind: 'found', ...extent };
    }
    marker = bytes.indexOf(E_BYTE, marker + 1);
  }
  if (partial) return { kind: 'incomplete' };
  reader.unvalidatedFrom = Math.min(reader.unvalidatedFrom, dataStart);
  return fallback === undefined ? { kind: 'missing' } : { kind: 'found', ...fallback };
}

function endOfImage(bytes: Uint8Array, marker: number): number | undefined {
  if (bytes[marker] !== E_BYTE || bytes[marker + 1] !== I_BYTE) return undefined;
  const next = bytes[marker + 2];
  if (next !== undefined && !isWhitespace(next) && !DELIMITERS.includes(next)) return undefined;
  return marker + 2;
}

function looksLikeContent(bytes: Uint8Array, start: number): boolean {
  const slice = bytes.subarray(start, start + LOOKAHEAD_BYTES);
  const truncated = start + slice.length < bytes.length;
  const tokenizer = createContentTokenizer(slice);
  for (let count = 0; count < LOOKAHEAD_TOKENS; count++) {
    const kind = nextContentToken(tokenizer);
    if (kind === 'end') return true;
    if (kind === 'operator') return isKnownOperator(tokenizer.token.text);
    if (kind === 'malformed') return truncated && tokenizer.lexer.position >= slice.length;
  }
  return true;
}

function trimLineEnding(bytes: Uint8Array, dataStart: number, end: number): number {
  if (end <= dataStart) return end;
  if (bytes[end - 1] === LINE_FEED && end - 1 > dataStart && bytes[end - 2] === CARRIAGE_RETURN) {
    return end - 2;
  }
  return end - 1;
}

function skipWhitespace(bytes: Uint8Array, start: number): number {
  let position = start;
  while (position < bytes.length && isWhitespace(bytes[position] ?? -1)) position += 1;
  return position;
}

function isCount(value: PdfObject | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
