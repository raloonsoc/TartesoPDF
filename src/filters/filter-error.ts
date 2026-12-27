type FilterErrorOptions = ErrorOptions & { readonly decodedBytes?: number };

export class FilterError extends Error {
  override readonly name: string = 'FilterError';
  readonly decodedBytes: number;

  constructor(message: string, options?: FilterErrorOptions) {
    super(message, options);
    this.decodedBytes = options?.decodedBytes ?? 0;
  }
}

export class FilterLimitError extends FilterError {
  override readonly name = 'FilterLimitError';
}

export class FilterDamageError extends FilterError {
  override readonly name = 'FilterDamageError';

  constructor(
    message: string,
    readonly salvaged: Uint8Array,
    options?: ErrorOptions,
  ) {
    super(message, { ...options, decodedBytes: salvaged.length });
  }
}

export function filterDamage(
  message: string,
  salvaged: Uint8Array,
  options?: ErrorOptions,
): FilterError {
  if (salvaged.length === 0) return new FilterError(message, options);
  return new FilterDamageError(message, salvaged, options);
}
