import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';

export const INVISIBLE_FLAG = 1;
export const HIDDEN_FLAG = 2;
export const NO_ROTATE_FLAG = 16;
export const NO_VIEW_FLAG = 32;
export const HIDDEN_OR_NO_VIEW_FLAGS = HIDDEN_FLAG | NO_VIEW_FLAG;

export function hasAnnotationFlag(
  document: CosDocument,
  annotation: PdfDictionary,
  mask: number,
): boolean {
  const flags = document.resolve(annotation.entries.get('F') ?? null);
  return typeof flags === 'number' && (flags & mask) !== 0;
}
