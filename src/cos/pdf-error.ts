export class PdfError extends Error {
  override readonly name: string = 'PdfError';

  constructor(message: string, position?: number, options?: ErrorOptions) {
    super(position === undefined ? message : `${message} (byte ${position})`, options);
  }
}

export class PdfOffsetError extends PdfError {
  override readonly name = 'PdfOffsetError';
}

export class PdfPasswordError extends PdfError {
  override readonly name = 'PdfPasswordError';
}

export class PdfRecursionError extends PdfError {
  override readonly name = 'PdfRecursionError';
}

export class PdfUnrecoverableError extends PdfError {
  override readonly name: string = 'PdfUnrecoverableError';
}

export class PdfStreamLimitError extends PdfUnrecoverableError {
  override readonly name = 'PdfStreamLimitError';
}
