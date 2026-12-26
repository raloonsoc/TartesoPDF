export class PdfError extends Error {
  override readonly name = 'PdfError';

  constructor(message: string, position?: number, options?: ErrorOptions) {
    super(position === undefined ? message : `${message} (byte ${position})`, options);
  }
}
