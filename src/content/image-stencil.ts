import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { type StencilImage, unpackStencil } from '../images/stencil.ts';
import type { ImageDimensions } from './image-fields.ts';
import { readImageData } from './image-samples.ts';

const BITS_PER_STENCIL = 1;

export function isStencilImage(document: CosDocument, dictionary: PdfDictionary): boolean {
  const entry = dictionary.entries.get('ImageMask');
  return entry !== undefined && document.resolve(entry) === true;
}

export function readStencil(
  document: CosDocument,
  stream: PdfStream,
  { width, height }: ImageDimensions,
  label: string,
): StencilImage & { readonly problem?: string | undefined } {
  const dictionary = stream.dictionary;
  const bitsEntry = dictionary.entries.get('BitsPerComponent');
  if (bitsEntry !== undefined && document.resolve(bitsEntry) !== BITS_PER_STENCIL) {
    throw new PdfError(`${label} debe tener /BitsPerComponent 1`);
  }
  const paintedBit = readPaintedBit(document, dictionary);
  const streamData = readImageData(document, stream, width, height);
  if (streamData.kind === 'dct') {
    throw new PdfError(`${label} con DCTDecode no está admitida`);
  }
  const stencil = unpackStencil(streamData.data, width, height, paintedBit);
  return { rows: () => stencil.rows(), problem: streamData.problem };
}

function readPaintedBit(document: CosDocument, dictionary: PdfDictionary): 0 | 1 {
  const entry = dictionary.entries.get('Decode');
  if (entry === undefined) return 0;
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError('Se esperaba un array en /Decode de la máscara');
  }
  if (value.items.length !== 2) {
    throw new PdfError('/Decode de la máscara debe tener dos entradas');
  }
  const first = document.resolve(value.items[0] ?? null);
  const second = document.resolve(value.items[1] ?? null);
  if (first === 0 && second === 1) return 0;
  if (first === 1 && second === 0) return 1;
  throw new PdfError('/Decode de la máscara debe ser [0 1] o [1 0]');
}
