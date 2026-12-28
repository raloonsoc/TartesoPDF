import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { type ContentTokenizer, nextContentToken } from './content-tokenizer.ts';
import { type InlineImageReader, locateInlineData } from './inline-image-end.ts';
import { type Operand, readOperand } from './operand-parser.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export const MAX_INLINE_IMAGE_TOKENS = 64;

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

const COLOR_SPACES: ReadonlyMap<string, string> = new Map([
  ['G', 'DeviceGray'],
  ['RGB', 'DeviceRGB'],
  ['CMYK', 'DeviceCMYK'],
  ['I', 'Indexed'],
]);

export type InlineImage = {
  readonly dictionary: PdfDictionary;
  readonly data: Uint8Array;
};

export function readInlineImage(
  tokenizer: ContentTokenizer,
  recorder: ProblemRecorder,
  reader: InlineImageReader,
  partial: boolean,
): InlineImage | 'incomplete' | undefined {
  const entries = readEntries(tokenizer, recorder);
  if (entries === undefined) {
    addProblem(recorder, 'Imagen en línea sin ID');
    return undefined;
  }
  const dictionary: PdfDictionary = { kind: 'dictionary', entries };
  const { bytes, lexer } = tokenizer;
  const location = locateInlineData(bytes, lexer.position, dictionary, reader, partial);
  if (location.kind === 'incomplete') return 'incomplete';
  if (location.kind !== 'found') {
    lexer.position = bytes.length;
    addProblem(
      recorder,
      location.kind === 'missing'
        ? 'Imagen en línea sin EI'
        : 'Se agotó el presupuesto para localizar el fin de las imágenes en línea',
    );
    return undefined;
  }
  lexer.position = location.after;
  return { dictionary, data: bytes.subarray(location.dataStart, location.dataEnd) };
}

function readEntries(
  tokenizer: ContentTokenizer,
  recorder: ProblemRecorder,
): Map<string, PdfObject> | undefined {
  const entries = new Map<string, PdfObject>([['Subtype', { kind: 'name', value: 'Image' }]]);
  const abbreviated = new Set<string>();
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
    let value = readOperand(tokenizer, recorder);
    const fullKey = KEYS.get(key);
    if (fullKey !== undefined) abbreviated.add(fullKey);
    else if (abbreviated.has(key)) value = undefined;
    if (value !== undefined) addEntry(entries, fullKey ?? key, value);
    key = undefined;
  }
}

function addEntry(entries: Map<string, PdfObject>, key: string, value: Operand): void {
  if (key === 'ColorSpace') entries.set(key, expandNames(value, COLOR_SPACES));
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
