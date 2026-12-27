const PDF_WHITESPACE: readonly number[] = [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20];

export function isFilterWhitespace(byte: number): boolean {
  return byte <= 0x20 && PDF_WHITESPACE.includes(byte);
}
