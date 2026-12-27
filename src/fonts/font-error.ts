export class FontError extends Error {
  override readonly name = 'FontError';
}

export class BrokenCharstringError extends FontError {
  constructor(
    message: string,
    readonly advanceWidth: number,
  ) {
    super(message);
  }
}
