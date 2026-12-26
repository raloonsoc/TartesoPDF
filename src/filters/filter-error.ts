export class FilterError extends Error {
  override readonly name: string = 'FilterError';
}

export class FilterLimitError extends FilterError {
  override readonly name = 'FilterLimitError';
}
