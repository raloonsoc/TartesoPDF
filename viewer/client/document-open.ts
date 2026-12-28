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
): Promise<DocumentSummary> {
  validateUploadFile(file);
  if (previousId !== undefined) await api.deleteDocument(previousId);
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > MAX_CLIENT_UPLOAD_BYTES) {
    throw new UploadValidationError('El PDF supera el tamaño permitido de 64 MiB');
  }
  return api.uploadDocument(bytes, file.name, signal);
}
