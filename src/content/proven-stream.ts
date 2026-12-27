import type { CosDocument } from '../cos/document.ts';
import type { PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';

export type ProvenStream = {
  readonly bytes: Uint8Array;
  readonly recovered: boolean;
};

export function readProvenStream(
  document: CosDocument,
  stream: PdfStream,
  provesComplete: (bytes: Uint8Array) => boolean,
): ProvenStream {
  try {
    return { bytes: document.readRetainedStream(stream), recovered: false };
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    const bytes = document.readRetainedStream(stream, 'recover');
    if (!provesComplete(bytes)) throw error;
    return { bytes, recovered: true };
  }
}
