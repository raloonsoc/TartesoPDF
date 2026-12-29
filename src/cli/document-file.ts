import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';

const MAX_WHOLE_FILE_BYTES = 4 * 1024 * 1024;
const MAX_READ_BYTES = 1024 * 1024 * 1024;

type FilePieces = {
  readonly length: number;
  read(target: Uint8Array, position: number): number;
};

export type DocumentFile = Uint8Array | FilePieces;

export function readDocumentFile(path: string): DocumentFile {
  const descriptor = openSync(path, 'r');
  let kept = false;
  try {
    const status = fstatSync(descriptor);
    if (!status.isFile() || status.size <= MAX_WHOLE_FILE_BYTES) return readFileSync(descriptor);
    kept = true;
    return {
      length: status.size,
      read: (target, position) =>
        readSync(descriptor, target, 0, Math.min(target.length, MAX_READ_BYTES), position),
    };
  } finally {
    if (!kept) closeSync(descriptor);
  }
}
