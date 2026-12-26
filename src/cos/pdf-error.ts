export class PdfError extends Error {
  override readonly name: string = 'PdfError';

  constructor(message: string, position?: number, options?: ErrorOptions) {
    super(position === undefined ? message : `${message} (byte ${position})`, options);
  }
}

export class PdfOffsetError extends PdfError {
  override readonly name = 'PdfOffsetError';
}

export class PdfUnrecoverableError extends PdfError {
  override readonly name = 'PdfUnrecoverableError';
}
