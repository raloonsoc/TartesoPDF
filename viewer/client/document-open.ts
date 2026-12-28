import type { DocumentSummary, ViewerApi } from './api.ts';

export const MAX_CLIENT_UPLOAD_BYTES = 64 * 1024 * 1024;

export class UploadValidationError extends Error {
  override readonly name = 'UploadValidationError';
}

export type OpenableFile = {
  readonly name: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
};

export type ReplacementCommit = (summary: DocumentSummary) => boolean;

function abortError(): Error {
  const error = new Error('Petición cancelada');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError();
}

async function discardUploaded(api: Pick<ViewerApi, 'deleteDocument'>, id: string): Promise<void> {
  await api.deleteDocument(id).catch(() => undefined);
}

export function validateUploadFile(file: { readonly size: number }): void {
  if (!Number.isFinite(file.size) || file.size < 0) {
    throw new UploadValidationError('El tamaño del fichero no es válido');
  }
  if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
    throw new UploadValidationError('El PDF supera el tamaño permitido de 64 MiB');
  }
}

export async function openDocumentReplacing(
  api: Pick<ViewerApi, 'uploadDocument' | 'deleteDocument'>,
  previousId: string | undefined,
  file: OpenableFile,
  signal?: AbortSignal,
  commit?: ReplacementCommit,
): Promise<DocumentSummary> {
  validateUploadFile(file);
  throwIfAborted(signal);
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > MAX_CLIENT_UPLOAD_BYTES) {
    throw new UploadValidationError('El PDF supera el tamaño permitido de 64 MiB');
  }
  throwIfAborted(signal);
  const summary = await api.uploadDocument(bytes, file.name, signal);
  if (signal?.aborted === true) {
    await discardUploaded(api, summary.id);
    throw abortError();
  }
  if (commit !== undefined) {
    let accepted = false;
    try {
      accepted = commit(summary);
    } catch (error) {
      await discardUploaded(api, summary.id);
      throw error;
    }
    if (!accepted) {
      await discardUploaded(api, summary.id);
      throw abortError();
    }
  }
  if (previousId !== undefined && previousId !== summary.id) {
    try {
      await api.deleteDocument(previousId);
    } catch (error) {
      if (commit === undefined) await discardUploaded(api, summary.id);
      throw error;
    }
  }
  return summary;
}
