import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { PdfError, PdfStreamLimitError, PdfUnrecoverableError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import type { JpxBudget } from '../images/jpx-budget.ts';
import { type ColorSpace, DEVICE_GRAY, withoutIccIdentity } from './color-space.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import type { ImagePlane } from './draw-target.ts';
import { createComponentRows } from './image-component-rows.ts';
import {
  type ImageDimensions,
  readBitsPerComponent,
  readDecodeArray,
  readImageDimensions,
} from './image-fields.ts';
import { isJpxStream, readJpxSource } from './image-jpx.ts';
import { isStencilImage, readStencil } from './image-stencil.ts';
import { clearRowsFrom } from './missing-rows.ts';

export type ImageMaskSet = ImagePlane & {
  readonly matte: readonly number[] | undefined;
  readonly declared: ImageDimensions;
  readonly opaque?: boolean;
};

export function readImageMasks(
  document: CosDocument,
  baseStream: PdfStream,
  dictionary: PdfDictionary,
  baseComponents: number,
  resources: PdfDictionary | undefined,
  budget: JpxBudget,
): ImageMaskSet | undefined {
  const softEntry = softMaskEntry(document, dictionary);
  if (softEntry !== undefined) {
    return readSoftMask(
      document,
      baseStream,
      softEntry,
      '/SMask',
      baseComponents,
      resources,
      budget,
    );
  }
  const maskEntry = dictionary.entries.get('Mask');
  if (maskEntry === undefined || isColorKey(document, maskEntry)) return undefined;
  if (isGrayImageMask(document, maskEntry, resources)) {
    return readSoftMask(
      document,
      baseStream,
      maskEntry,
      '/Mask',
      baseComponents,
      resources,
      budget,
    );
  }
  const stencil = readStencilMask(document, baseStream, maskEntry, budget);
  const { width, height, extent, problem } = stencil;
  const rows = (): Iterator<Uint8Array> => stencil.rows();
  return { width, height, extent, problem, rows, matte: undefined, declared: stencil };
}

export function softMaskEntry(
  document: CosDocument,
  dictionary: PdfDictionary,
): PdfObject | undefined {
  const entry = dictionary.entries.get('SMask');
  if (entry === undefined || document.resolve(entry) === null) return undefined;
  return entry;
}

export type StencilSoftMask = {
  readonly mask: ImageMaskSet | undefined;
  readonly problem: string | undefined;
};

export function readStencilSoftMask(
  document: CosDocument,
  stream: PdfStream,
  resources: PdfDictionary | undefined,
  budget: JpxBudget,
): StencilSoftMask {
  try {
    const entry = softMaskEntry(document, stream.dictionary);
    if (entry === undefined) return { mask: undefined, problem: undefined };
    const mask = readSoftMask(document, stream, entry, '/SMask', 1, resources, budget);
    requireEveryRow(document, mask);
    return { mask, problem: undefined };
  } catch (error) {
    if (!(error instanceof PdfError) && !(error instanceof ImageError)) throw error;
    if (error instanceof PdfUnrecoverableError && !(error instanceof PdfStreamLimitError)) {
      throw error;
    }
    const problem = `Se pinta la máscara de imagen sin su /SMask: ${error.message}`;
    return { mask: undefined, problem };
  }
}

function requireEveryRow(document: CosDocument, mask: ImageMaskSet): void {
  if (mask.problem !== undefined) throw new ImageError(mask.problem);
  document.chargeWork(mask.width * mask.height);
  const rows = mask.rows();
  for (let row = 0; row < mask.height; row++) {
    if (rows.next().done === true) throw new ImageError('La máscara suave termina antes de tiempo');
  }
}

function isColorKey(document: CosDocument, entry: PdfObject): boolean {
  const value = document.resolve(entry);
  return value !== null && typeof value === 'object' && value.kind === 'array';
}

function readSoftMask(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
  label: '/SMask' | '/Mask',
  baseComponents: number,
  resources: PdfDictionary | undefined,
  budget: JpxBudget,
): ImageMaskSet {
  const stream = resolveMaskStream(document, baseStream, entry, label);
  rejectNestedMasks(document, stream, baseStream);
  const dictionary = stream.dictionary;
  validateMaskSubtype(document, dictionary, '/SMask');
  if (isStencilImage(document, dictionary)) {
    throw new PdfError('/SMask no puede ser una máscara de imagen /ImageMask');
  }
  const size = readImageDimensions(document, dictionary, '/SMask');
  if (isJpxStream(document, dictionary)) {
    const ownSpace = label === '/Mask' && !dictionary.entries.has('ColorSpace');
    const source = readJpxSource(
      document,
      stream,
      ownSpace ? undefined : DEVICE_GRAY,
      budget,
      true,
    );
    if (source.space !== DEVICE_GRAY) throw new PdfError('/Mask sin /ImageMask debe ser gris');
    const decode = dictionary.entries.has('ColorSpace')
      ? readDecodeArray(document, dictionary, [0, 1])
      : [0, 1];
    const rows = source.components(decode);
    const matte = readMatte(document, dictionary, baseComponents);
    const { width, height, extent, sourceWidth, sourceHeight } = source;
    const declared = { width: sourceWidth, height: sourceHeight };
    return {
      width,
      height,
      extent,
      declared,
      rows: () => rows.rows(),
      problem: rows.problem,
      matte,
    };
  }
  const colorSpaceObject = dictionary.entries.get('ColorSpace');
  if (colorSpaceObject === undefined) throw new PdfError('/SMask no tiene /ColorSpace');
  const colorSpace = resolveColorSpace(document, resources, colorSpaceObject, false);
  if (colorSpace.kind !== 'supported' || !isGray(colorSpace.space)) {
    throw new PdfError('/SMask debe usar el espacio de color DeviceGray');
  }
  const decode = readDecodeArray(document, dictionary, [0, 1]);
  const bitsPerComponent = readBitsPerComponent(document, dictionary);
  const rows = createComponentRows(
    document,
    stream,
    { ...size, components: 1, bitsPerComponent, decode },
    true,
  );
  const { width, height, extent } = rows;
  const matte = readMatte(document, dictionary, baseComponents);
  return {
    width,
    height,
    rows: () => clearRowsFrom(rows.rows(), rows.validRows, height),
    problem: rows.problem,
    matte,
    extent,
    declared: size,
    opaque: rows.problem === undefined && rows.isSaturated?.() === true,
  };
}

function readStencilMask(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
  budget: JpxBudget,
): ImagePlane {
  const stream = resolveMaskStream(document, baseStream, entry, '/Mask');
  const dictionary = stream.dictionary;
  validateMaskSubtype(document, dictionary, '/Mask');
  if (!isStencilImage(document, dictionary)) {
    throw new PdfError('/Mask debe ser un stream de imagen con /ImageMask true');
  }
  const size = readImageDimensions(document, dictionary, '/Mask');
  const stencil = readStencil(document, stream, size, '/Mask de imagen', budget);
  if (softMaskEntry(document, dictionary) === undefined) return stencil;
  const { width, height } = stencil;
  const problem = stencil.problem ?? '/Mask de imagen: se ignora su /SMask';
  return { width, height, problem, rows: () => stencil.rows() };
}

function isGrayImageMask(
  document: CosDocument,
  entry: PdfObject,
  resources: PdfDictionary | undefined,
): boolean {
  const stream = document.resolve(entry);
  if (stream === null || typeof stream !== 'object' || stream.kind !== 'stream') return false;
  if (isStencilImage(document, stream.dictionary)) return false;
  const space = stream.dictionary.entries.get('ColorSpace');
  if (space === undefined) return isJpxStream(document, stream.dictionary);
  const colorSpace = resolveColorSpace(document, resources, space, false);
  return colorSpace.kind === 'supported' && isGray(colorSpace.space);
}

function resolveMaskStream(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
  label: string,
): PdfStream {
  const resolved = document.resolve(entry);
  if (resolved === null || typeof resolved !== 'object' || resolved.kind !== 'stream') {
    throw new PdfError(`${label}: se esperaba un stream de imagen`);
  }
  if (resolved === baseStream) {
    throw new PdfError(`${label}: la máscara se referencia cíclicamente a sí misma`);
  }
  return resolved;
}

function rejectNestedMasks(document: CosDocument, stream: PdfStream, baseStream: PdfStream): void {
  const dictionary = stream.dictionary;
  for (const key of ['SMask', 'Mask']) {
    const nested = dictionary.entries.get(key);
    if (nested === undefined) continue;
    let resolved: PdfObject;
    try {
      resolved = document.resolve(nested);
    } catch (error) {
      if (error instanceof PdfError) {
        throw new PdfError(`/SMask: ciclo en las máscaras: ${error.message}`, undefined, {
          cause: error,
        });
      }
      throw error;
    }
    if (resolved === null) continue;
    if (resolved === baseStream || resolved === stream) {
      throw new PdfError('/SMask: ciclo en las máscaras de imagen');
    }
    throw new PdfError('/SMask: las máscaras compuestas no están admitidas');
  }
}

function validateMaskSubtype(
  document: CosDocument,
  dictionary: PdfDictionary,
  label: string,
): void {
  const subtype = dictionary.entries.get('Subtype');
  if (subtype === undefined) return;
  const value = document.resolve(subtype);
  if (
    value === null ||
    typeof value !== 'object' ||
    value.kind !== 'name' ||
    value.value !== 'Image'
  ) {
    throw new PdfError(`${label}: el stream de máscara no es una imagen`);
  }
}

export function readMatte(
  document: CosDocument,
  dictionary: PdfDictionary,
  components: number,
): readonly number[] | undefined {
  const entry = dictionary.entries.get('Matte');
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError('Se esperaba un array en /Matte');
  }
  if (value.items.length !== components) {
    throw new PdfError('/Matte debe tener un valor por componente de la imagen');
  }
  const matte: number[] = [];
  for (const item of value.items) {
    const number = document.resolve(item);
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      throw new PdfError('/Matte contiene un valor no numérico');
    }
    matte.push(number);
  }
  return matte;
}

function isGray(space: ColorSpace): boolean {
  const { kind, components } = withoutIccIdentity(space);
  return kind === 'gray' || kind === 'cal-gray' || (kind === 'profile' && components === 1);
}
