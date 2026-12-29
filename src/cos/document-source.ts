import { type OpenedEncryption, openDocumentEncryption } from './encryption.ts';
import type { FileBytes } from './file-bytes.ts';
import type { PdfDictionary } from './objects.ts';
import { PdfError, PdfOffsetError, PdfUnrecoverableError } from './pdf-error.ts';
import { readXref } from './xref.ts';
import { rebuildXref } from './xref-recovery.ts';
import type { XrefLookup } from './xref-entries.ts';

export type DocumentSource = {
  readonly entries: XrefLookup;
  readonly trailer: PdfDictionary;
  readonly encryption: OpenedEncryption | undefined;
};

export function readDocumentSource(file: FileBytes, checkDeadline: () => void): DocumentSource {
  let xref: ReturnType<typeof readXref>;
  try {
    xref = readXref(file, checkDeadline);
  } catch (error) {
    if (!(error instanceof PdfError) || error instanceof PdfUnrecoverableError) throw error;
    return rebuildOrThrow(file, checkDeadline, error);
  }
  const { entries, trailer } = xref;
  try {
    return { entries, trailer, encryption: openDocumentEncryption(file, entries, trailer) };
  } catch (error) {
    if (!(error instanceof PdfOffsetError)) throw error;
    return rebuildOrThrow(file, checkDeadline, error);
  }
}

function rebuildOrThrow(
  file: FileBytes,
  checkDeadline: () => void,
  cause: PdfError,
): DocumentSource {
  const rebuilt = rebuildXref(file.all(), checkDeadline);
  if (rebuilt === undefined) throw cause;
  return rebuilt;
}
