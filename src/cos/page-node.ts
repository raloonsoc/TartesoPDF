import type { CosDocument } from './document.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { asDictionary } from './page-attributes.ts';
import { PdfError } from './pdf-error.ts';

export type BrokenNode = {
  readonly kind: 'broken';
  readonly error: PdfError;
};

export type PageNode =
  | {
      readonly kind: 'branch';
      readonly dictionary: PdfDictionary;
      readonly objectNumber: number | undefined;
      readonly kids: readonly PdfObject[];
      readonly kidsNumber: number | undefined;
    }
  | { readonly kind: 'leaf'; readonly dictionary: PdfDictionary }
  | BrokenNode;

const MISSING_NODE: BrokenNode = {
  kind: 'broken',
  error: new PdfError('Se esperaba un nodo del árbol de páginas'),
};

export function readPageNode(
  document: CosDocument,
  object: PdfObject,
  keeps: (objectNumber: number) => boolean,
): PageNode {
  try {
    const node = document.follow(object, keeps);
    const dictionary = asDictionary(node.value);
    if (dictionary === undefined) return MISSING_NODE;
    const type = readType(document, dictionary, keeps);
    if (type === 'Page') return { kind: 'leaf', dictionary };
    const kids = readKids(document, dictionary, keeps);
    if (kids !== undefined) {
      return { kind: 'branch', dictionary, objectNumber: node.objectNumber, ...kids };
    }
    if (type === 'Pages') {
      return {
        kind: 'broken',
        error: new PdfError('Falta /Kids en un nodo del árbol de páginas'),
      };
    }
    return { kind: 'leaf', dictionary };
  } catch (error) {
    if (error instanceof PdfError) return { kind: 'broken', error };
    throw error;
  }
}

function readType(
  document: CosDocument,
  dictionary: PdfDictionary,
  keeps: (objectNumber: number) => boolean,
): string | undefined {
  const object = dictionary.entries.get('Type');
  if (object === undefined) return undefined;
  const { value } = document.follow(object, keeps);
  if (value === null || typeof value !== 'object' || value.kind !== 'name') return undefined;
  return value.value;
}

function readKids(
  document: CosDocument,
  dictionary: PdfDictionary,
  keeps: (objectNumber: number) => boolean,
): { kids: readonly PdfObject[]; kidsNumber: number | undefined } | undefined {
  const object = dictionary.entries.get('Kids');
  if (object === undefined) return undefined;
  const { value, objectNumber } = document.follow(object, keeps);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') return undefined;
  return { kids: value.items, kidsNumber: objectNumber };
}
