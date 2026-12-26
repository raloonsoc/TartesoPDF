import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { baseEncoding, type EncodingName } from '../fonts/encodings.ts';
import type { SimpleEncoding } from '../fonts/simple-truetype.ts';

export type ParsedFontEncoding = {
  readonly encoding: SimpleEncoding;
  readonly hasEncoding: boolean;
  readonly names: readonly (string | undefined)[] | undefined;
};

const SIMPLE_CODE_COUNT = 256;

export function parseFontEncoding(
  document: CosDocument,
  dictionary: PdfDictionary,
  symbolic: boolean,
): ParsedFontEncoding {
  const entry = dictionary.entries.get('Encoding');
  if (entry === undefined) return absentEncoding(symbolic);
  const value = document.resolve(entry);
  if (isName(value)) {
    const names = buildBaseEncoding(value.value, symbolic);
    return { encoding: { symbolic, names }, hasEncoding: true, names };
  }
  if (isDictionary(value)) {
    const names = buildFromDictionary(document, value, symbolic);
    return { encoding: { symbolic, names }, hasEncoding: true, names };
  }
  return absentEncoding(symbolic);
}

function absentEncoding(symbolic: boolean): ParsedFontEncoding {
  return { encoding: { symbolic, names: undefined }, hasEncoding: false, names: undefined };
}

function knownEncoding(name: string): EncodingName | undefined {
  switch (name) {
    case 'StandardEncoding':
      return 'StandardEncoding';
    case 'WinAnsiEncoding':
      return 'WinAnsiEncoding';
    case 'MacRomanEncoding':
      return 'MacRomanEncoding';
    default:
      return undefined;
  }
}

function buildBaseEncoding(
  baseName: string | undefined,
  symbolic: boolean,
): (string | undefined)[] {
  let source: readonly (string | undefined)[] | undefined;
  if (baseName !== undefined) {
    const known = knownEncoding(baseName);
    if (known !== undefined) source = baseEncoding(known);
  }
  if (source === undefined && !symbolic) source = baseEncoding('StandardEncoding');
  const names: (string | undefined)[] = [];
  for (let code = 0; code < SIMPLE_CODE_COUNT; code++) names.push(source?.[code]);
  return names;
}

function buildFromDictionary(
  document: CosDocument,
  dictionary: PdfDictionary,
  symbolic: boolean,
): (string | undefined)[] {
  let baseName: string | undefined;
  const baseEntry = dictionary.entries.get('BaseEncoding');
  if (baseEntry !== undefined) {
    const baseValue = document.resolve(baseEntry);
    if (isName(baseValue)) baseName = baseValue.value;
  }
  const names = buildBaseEncoding(baseName, symbolic);
  const differencesEntry = dictionary.entries.get('Differences');
  if (differencesEntry === undefined) return names;
  const differences = document.resolve(differencesEntry);
  if (differences === null || typeof differences !== 'object' || differences.kind !== 'array') {
    return names;
  }
  let current: number | undefined;
  for (const itemObject of differences.items) {
    const item = document.resolve(itemObject);
    if (typeof item === 'number') {
      if (Number.isInteger(item)) current = item;
      continue;
    }
    if (!isName(item)) continue;
    if (current === undefined) continue;
    if (Number.isInteger(current) && current >= 0 && current < SIMPLE_CODE_COUNT) {
      names[current] = item.value;
    }
    current += 1;
  }
  return names;
}

function isName(value: PdfObject | undefined): value is Extract<PdfObject, { kind: 'name' }> {
  return (
    value !== undefined && value !== null && typeof value === 'object' && value.kind === 'name'
  );
}

function isDictionary(
  value: PdfObject | undefined,
): value is Extract<PdfObject, { kind: 'dictionary' }> {
  return (
    value !== undefined &&
    value !== null &&
    typeof value === 'object' &&
    value.kind === 'dictionary'
  );
}
