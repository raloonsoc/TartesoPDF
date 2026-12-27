import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { adaptationToSrgb, type WhitePoint } from './cie-color.ts';
import { type ColorSpace, DEVICE_GRAY, DEVICE_RGB, unitRanges } from './color-space.ts';
import { readOptionalEntry } from './color-space-entries.ts';

const D50_WHITE: WhitePoint = [0.9642, 1, 0.8249];
const DEFAULT_LAB_RANGE: readonly number[] = [-100, 100, -100, 100];
const LAB_LIGHTNESS_RANGE: readonly number[] = [0, 100];
const IDENTITY_MATRIX: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function parseCalGray(document: CosDocument, object: PdfObject | undefined): ColorSpace {
  const dictionary = readDictionary(document, object);
  const white = readWhitePoint(document, dictionary);
  if (dictionary === undefined || white === undefined) return DEVICE_GRAY;
  const entry = dictionary.entries.get('Gamma');
  const gamma = entry === undefined ? 1 : document.resolve(entry);
  return {
    kind: 'cal-gray',
    components: 1,
    ranges: unitRanges(1),
    gamma: typeof gamma === 'number' && gamma > 0 ? gamma : 1,
    white,
    toLinear: adaptationToSrgb(white),
  };
}

export function parseCalRgb(document: CosDocument, object: PdfObject | undefined): ColorSpace {
  const dictionary = readDictionary(document, object);
  const white = readWhitePoint(document, dictionary);
  if (dictionary === undefined || white === undefined) return DEVICE_RGB;
  const gamma = readOptionalEntry(document, dictionary, 'Gamma', 3) ?? [1, 1, 1];
  const matrix = readOptionalEntry(document, dictionary, 'Matrix', 9) ?? IDENTITY_MATRIX;
  return {
    kind: 'cal-rgb',
    components: 3,
    ranges: unitRanges(3),
    gamma: Float64Array.from(gamma, (value) => (value > 0 ? value : 1)),
    matrix: Float64Array.from(matrix),
    toLinear: adaptationToSrgb(white),
  };
}

export function parseLab(document: CosDocument, object: PdfObject | undefined): ColorSpace {
  const dictionary = readDictionary(document, object);
  const white = readWhitePoint(document, dictionary) ?? D50_WHITE;
  const range =
    dictionary === undefined
      ? undefined
      : readOptionalEntry(document, dictionary, 'Range', DEFAULT_LAB_RANGE.length);
  return labSpace(white, range ?? DEFAULT_LAB_RANGE);
}

export function labSpace(white: WhitePoint, range: readonly number[]): ColorSpace {
  return {
    kind: 'lab',
    components: 3,
    ranges: Float64Array.from([...LAB_LIGHTNESS_RANGE, ...range]),
    white,
    toLinear: adaptationToSrgb(white),
  };
}

function readDictionary(
  document: CosDocument,
  object: PdfObject | undefined,
): PdfDictionary | undefined {
  return object === undefined ? undefined : asDictionary(document.resolve(object));
}

function readWhitePoint(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
): WhitePoint | undefined {
  if (dictionary === undefined) return undefined;
  const [x, y, z] = readOptionalEntry(document, dictionary, 'WhitePoint', 3) ?? [];
  if (x === undefined || y === undefined || z === undefined) return undefined;
  return x > 0 && y > 0 && z > 0 ? [x, y, z] : undefined;
}
