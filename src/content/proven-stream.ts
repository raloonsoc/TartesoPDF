import type { CosDocument } from '../cos/document.ts';
import type { PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { createCmapTokenizer, nextCmapToken } from '../fonts/cmap-lexer.ts';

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

export function closesCharacterMap(bytes: Uint8Array): boolean {
  const tokenizer = createCmapTokenizer(bytes);
  let depth = 0;
  let closed = false;
  for (let kind = nextCmapToken(tokenizer); kind !== 'end'; kind = nextCmapToken(tokenizer)) {
    if (kind === 'error') return false;
    if (kind !== 'word') continue;
    const { text } = tokenizer.token;
    if (text === '{') depth++;
    else if (text === '}' && depth === 0) return false;
    else if (text === '}') depth--;
    else if (text === 'endcmap' && depth === 0) closed = true;
  }
  return closed && depth === 0;
}
