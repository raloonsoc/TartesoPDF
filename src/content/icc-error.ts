import { PdfError } from '../cos/pdf-error.ts';

export class IccError extends PdfError {
  override readonly name = 'IccError';
}
