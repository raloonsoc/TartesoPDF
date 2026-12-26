import { CosDocument } from '../cos/document.ts';
import { readPages } from '../cos/page-tree.ts';
import { PdfError } from '../cos/pdf-error.ts';

export type OpenedDocument = {
  readonly pageCount: number;
};

export class DocumentError extends Error {
  override readonly name = 'DocumentError';
}

export function openDocument(bytes: Uint8Array): OpenedDocument {
  try {
    return { pageCount: readPages(CosDocument.open(bytes)).length };
  } catch (error) {
    if (error instanceof PdfError) throw new DocumentError(error.message, { cause: error });
    throw error;
  }
}
