import { isWhitespace } from '../cos/lexer.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { findEncodedEnd } from '../cos/stream-decoder.ts';
import {
  type ContentTokenizer,
  createContentTokenizer,
  nextContentToken,
} from './content-tokenizer.ts';
import { isKnownOperator } from './operator-names.ts';
import { type Operand, readOperand } from './operand-parser.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export const MAX_INLINE_IMAGE_TOKENS = 64;
const MAX_ENCODED_BYTES = 1024 * 1024;
const MAX_DECODED_BYTES = 4 * 1024 * 1024;
const MAX_FAILED_FILTER_ENDS = 16;
const MAX_REJECTED_CANDIDATES = 4096;
const LOOKAHEAD_BYTES = 256;
const LOOKAHEAD_TOKENS = 16;

const E_BYTE = 0x45;
const I_BYTE = 0x49;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const DELIMITERS: readonly number[] = [0x25, 0x28, 0x29, 0x2f, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d];

const KEYS: ReadonlyMap<string, string> = new Map([
  ['BPC', 'BitsPerComponent'],
  ['CS', 'ColorSpace'],
  ['D', 'Decode'],
  ['DP', 'DecodeParms'],
  ['F', 'Filter'],
  ['H', 'Height'],
  ['IM', 'ImageMask'],
  ['I', 'Interpolate'],
  ['L', 'Length'],
  ['W', 'Width'],
]);

const FILTERS: ReadonlyMap<string, string> = new Map([
  ['AHx', 'ASCIIHexDecode'],
  ['A85', 'ASCII85Decode'],
  ['LZW', 'LZWDecode'],
  ['Fl', 'FlateDecode'],
  ['RL', 'RunLengthDecode'],
  ['CCF', 'CCITTFaxDecode'],
  ['DCT', 'DCTDecode'],
]);

const COLOR_SPACES: ReadonlyMap<string, string> = new Map([
  ['G', 'DeviceGray'],
  ['RGB', 'DeviceRGB'],
  ['CMYK', 'DeviceCMYK'],
  ['I', 'Indexed'],
]);

export type InlineComponents = (colorSpace: PdfObject) => number | undefined;

export type InlineImage = {
  readonly dictionary: PdfDictionary;
  readonly data: Uint8Array;
};

export type InlineImageReader = {
  readonly components: InlineComponents;
  failedFilterEnds: number;
  rejectedCandidates: number;
};

export function createInlineImageReader(components: InlineComponents): InlineImageReader {
  return { components, failedFilterEnds: 0, rejectedCandidates: 0 };
}

type DataExtent = {
  readonly dataEnd: number;
  readonly after: number;
};

export function readInlineImage(
  tokenizer: ContentTokenizer,
  recorder: ProblemRecorder,
  reader: InlineImageReader,
): InlineImage | undefined {
  const entries = readEntries(tokenizer, recorder);
  if (entries === undefined) {
    addProblem(recorder, 'Imagen en línea sin ID');
    return undefined;
  }
  const dictionary: PdfDictionary = { kind: 'dictionary', entries };
  const { bytes, lexer } = tokenizer;
  const filtered = entries.has('Filter');
  const separator = lexer.position;
  const isCrLf = bytes[separator] === CARRIAGE_RETURN && bytes[separator + 1] === LINE_FEED;
  let dataStart = separator;
  if (isWhitespace(bytes[separator] ?? -1)) dataStart += isCrLf ? 2 : 1;

  let extent = measuredExtent(bytes, dataStart, dictionary, reader);
  if (extent === undefined && isCrLf && !filtered) {
    extent = measuredExtent(bytes, dataStart - 1, dictionary, reader);
    if (extent !== undefined) dataStart -= 1;
  }
  extent ??= searchedExtent(bytes, dataStart, reader);
  if (extent === undefined) {
    lexer.position = bytes.length;
    addProblem(recorder, 'Imagen en línea sin EI');
    return undefined;
  }
  lexer.position = extent.after;
  return { dictionary, data: bytes.subarray(dataStart, extent.dataEnd) };
}

function readEntries(
  tokenizer: ContentTokenizer,
  recorder: ProblemRecorder,
): Map<string, PdfObject> | undefined {
  const entries = new Map<string, PdfObject>([['Subtype', { kind: 'name', value: 'Image' }]]);
  let key: string | undefined;
  let tokenCount = 0;
  let overflowReported = false;
  for (;;) {
    const kind = nextContentToken(tokenizer);
    if (kind === 'end') return undefined;
    if (kind === 'operator' && tokenizer.token.text === 'ID') return entries;
    if (kind === 'malformed') addProblem(recorder, tokenizer.token.text);
    if (tokenCount >= MAX_INLINE_IMAGE_TOKENS) {
      if (!overflowReported) {
        addProblem(
          recorder,
          `La imagen en línea supera el tope de ${MAX_INLINE_IMAGE_TOKENS} operandos`,
        );
        overflowReported = true;
      }
      continue;
    }
    tokenCount += 1;
    if (key === undefined) {
      if (kind === 'name') key = tokenizer.token.text;
      continue;
    }
    const value = readOperand(tokenizer, recorder);
    if (value !== undefined) addEntry(entries, KEYS.get(key) ?? key, value);
    key = undefined;
  }
}

function addEntry(entries: Map<string, PdfObject>, key: string, value: Operand): void {
  if (key === 'Filter') entries.set(key, expandNames(value, FILTERS));
  else if (key === 'ColorSpace') entries.set(key, expandNames(value, COLOR_SPACES));
  else entries.set(key, value);
}

function expandNames(value: PdfObject, names: ReadonlyMap<string, string>): PdfObject {
  if (value === null || typeof value !== 'object') return value;
  if (value.kind === 'name') return expandName(value, names);
  if (value.kind !== 'array') return value;
  return { kind: 'array', items: value.items.map((item) => expandName(item, names)) };
}

function expandName(value: PdfObject, names: ReadonlyMap<string, string>): PdfObject {
  if (value === null || typeof value !== 'object' || value.kind !== 'name') return value;
  return { kind: 'name', value: names.get(value.value) ?? value.value };
}

function measuredExtent(
  bytes: Uint8Array,
  dataStart: number,
  dictionary: PdfDictionary,
  reader: InlineImageReader,
): DataExtent | undefined {
  const filtered = dictionary.entries.has('Filter');
  if (filtered && reader.failedFilterEnds >= MAX_FAILED_FILTER_ENDS) return undefined;
  const extent = validatedExtent(bytes, dataStart, dictionary, reader);
  if (extent === undefined && filtered) reader.failedFilterEnds += 1;
  return extent;
}

function validatedExtent(
  bytes: Uint8Array,
  dataStart: number,
  dictionary: PdfDictionary,
  reader: InlineImageReader,
): DataExtent | undefined {
  const length = knownLength(bytes, dataStart, dictionary, reader);
  if (length === undefined || dataStart + length > bytes.length) return undefined;
  const dataEnd = dataStart + length;
  const after = endOfImage(bytes, skipWhitespace(bytes, dataEnd));
  return after === undefined ? undefined : { dataEnd, after };
}

function knownLength(
  bytes: Uint8Array,
  dataStart: number,
  dictionary: PdfDictionary,
  reader: InlineImageReader,
): number | undefined {
  const declared = dictionary.entries.get('Length');
  if (isCount(declared)) return declared;
  const filter = dictionary.entries.get('Filter');
  if (filter === undefined) return computedLength(dictionary, reader.components);
  return filteredLength(bytes.subarray(dataStart), filter, dictionary);
}

function computedLength(
  dictionary: PdfDictionary,
  components: InlineComponents,
): number | undefined {
  const { entries } = dictionary;
  const width = entries.get('Width');
  const height = entries.get('Height');
  if (!isCount(width) || !isCount(height)) return undefined;
  if (entries.get('ImageMask') === true) return Math.ceil(width / 8) * height;
  const bits = entries.get('BitsPerComponent') ?? 8;
  const count = components(entries.get('ColorSpace') ?? null);
  if (!isCount(bits) || count === undefined) return undefined;
  return Math.ceil((width * count * bits) / 8) * height;
}

function filteredLength(
  data: Uint8Array,
  filter: PdfObject,
  dictionary: PdfDictionary,
): number | undefined {
  const name = firstItem(filter);
  if (name === null || typeof name !== 'object' || name.kind !== 'name') return undefined;
  const parameters = firstItem(dictionary.entries.get('DecodeParms') ?? null);
  const options =
    parameters !== null && typeof parameters === 'object' && parameters.kind === 'dictionary'
      ? parameters
      : null;
  return findEncodedEnd(
    data.subarray(0, MAX_ENCODED_BYTES),
    name.value,
    options,
    (object) => object,
    MAX_DECODED_BYTES,
  );
}

function firstItem(value: PdfObject): PdfObject {
  if (value !== null && typeof value === 'object' && value.kind === 'array') {
    return value.items[0] ?? null;
  }
  return value;
}

function searchedExtent(
  bytes: Uint8Array,
  dataStart: number,
  reader: InlineImageReader,
): DataExtent | undefined {
  let fallback: DataExtent | undefined;
  let marker = bytes.indexOf(E_BYTE, dataStart);
  while (marker >= 0) {
    const after = endOfImage(bytes, marker);
    const separated = marker === dataStart || isWhitespace(bytes[marker - 1] ?? -1);
    if (after !== undefined && separated) {
      const extent = { dataEnd: trimLineEnding(bytes, dataStart, marker), after };
      fallback ??= extent;
      if (reader.rejectedCandidates >= MAX_REJECTED_CANDIDATES) return fallback;
      if (looksLikeContent(bytes, after)) return extent;
      reader.rejectedCandidates += 1;
    }
    marker = bytes.indexOf(E_BYTE, marker + 1);
  }
  return fallback;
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
