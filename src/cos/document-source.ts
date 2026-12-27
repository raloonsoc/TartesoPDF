import { type OpenedEncryption, openDocumentEncryption } from './encryption.ts';
import type { PdfDictionary } from './objects.ts';
import { PdfError, PdfOffsetError, PdfUnrecoverableError } from './pdf-error.ts';
import { readXref } from './xref.ts';
import { rebuildXref } from './xref-recovery.ts';
import type { XrefEntry } from './xref-section.ts';

export type DocumentSource = {
  readonly entries: ReadonlyMap<number, XrefEntry>;
  readonly trailer: PdfDictionary;
  readonly encryption: OpenedEncryption | undefined;
};

export function readDocumentSource(bytes: Uint8Array, checkDeadline: () => void): DocumentSource {
  let xref: ReturnType<typeof readXref>;
  try {
    xref = readXref(bytes, checkDeadline);
  } catch (error) {
    if (!(error instanceof PdfError) || error instanceof PdfUnrecoverableError) throw error;
    return rebuildOrThrow(bytes, checkDeadline, error);
  }
  const { entries, trailer } = xref;
  try {
    return { entries, trailer, encryption: openDocumentEncryption(bytes, entries, trailer) };
  } catch (error) {
    if (!(error instanceof PdfOffsetError)) throw error;
    return rebuildOrThrow(bytes, checkDeadline, error);
  }
}

function rebuildOrThrow(
  bytes: Uint8Array,
  checkDeadline: () => void,
  cause: PdfError,
): DocumentSource {
  const rebuilt = rebuildXref(bytes, checkDeadline);
  if (rebuilt === undefined) throw cause;
  return rebuilt;
}
