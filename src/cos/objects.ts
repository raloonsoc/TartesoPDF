export type PdfName = { readonly kind: 'name'; readonly value: string };
export type PdfString = { readonly kind: 'string'; readonly bytes: Uint8Array };
export type PdfArray = { readonly kind: 'array'; readonly items: readonly PdfObject[] };
export type PdfDictionary = {
  readonly kind: 'dictionary';
  readonly entries: ReadonlyMap<string, PdfObject>;
};
export type PdfReference = {
  readonly kind: 'reference';
  readonly objectNumber: number;
  readonly generation: number;
};
export type PdfStream = {
  readonly kind: 'stream';
  readonly dictionary: PdfDictionary;
  readonly dataStart: number;
};
export type PdfObject =
  | null
  | boolean
  | number
  | PdfName
  | PdfString
  | PdfArray
  | PdfDictionary
  | PdfReference
  | PdfStream;
