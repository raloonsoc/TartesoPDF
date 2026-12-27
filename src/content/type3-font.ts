import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { Matrix } from './matrix.ts';

const MATRIX_ITEMS = 6;
const DEFAULT_GLYPH_SCALE = 0.001;

export type Type3Program = {
  readonly drawable: boolean;
  readonly matrix: Matrix;
  readonly resources: PdfDictionary | undefined;
  procedure(code: number): PdfStream | undefined;
};

export function readType3Program(
  document: CosDocument,
  dictionary: PdfDictionary,
  names: readonly (string | undefined)[] | undefined,
): Type3Program {
  const procedures = readEntry(document, dictionary, 'CharProcs');
  return {
    drawable: procedures !== undefined,
    matrix: readFontMatrix(document, dictionary),
    resources: readEntry(document, dictionary, 'Resources'),
    procedure(code) {
      const name = names?.[code];
      const entry = name === undefined ? undefined : procedures?.entries.get(name);
      if (entry === undefined) return undefined;
      const value = document.resolve(entry);
      if (value === null || typeof value !== 'object' || value.kind !== 'stream') {
        throw new PdfError(`El charproc /${name} no es un stream`);
      }
      return value;
    },
  };
}

function readEntry(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
): PdfDictionary | undefined {
  const entry = dictionary.entries.get(key);
  return entry === undefined ? undefined : asDictionary(document.resolve(entry));
}

function readFontMatrix(document: CosDocument, dictionary: PdfDictionary): Matrix {
  const fallback = { a: DEFAULT_GLYPH_SCALE, b: 0, c: 0, d: DEFAULT_GLYPH_SCALE, e: 0, f: 0 };
  const entry: PdfObject = dictionary.entries.get('FontMatrix') ?? null;
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') return fallback;
  const numbers = value.items.map((item) => document.resolve(item));
  const [a, b, c, d, e, f] = numbers;
  if (
    numbers.length !== MATRIX_ITEMS ||
    !isFiniteNumber(a) ||
    !isFiniteNumber(b) ||
    !isFiniteNumber(c) ||
    !isFiniteNumber(d) ||
    !isFiniteNumber(e) ||
    !isFiniteNumber(f)
  ) {
    return fallback;
  }
  return { a, b, c, d, e, f };
}

function isFiniteNumber(value: PdfObject | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
