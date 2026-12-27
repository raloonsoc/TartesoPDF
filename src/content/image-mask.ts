import type { CosDocument } from '../cos/document.ts';
import { type ColorSpace, DEVICE_GRAY, withoutIccIdentity } from './color-space.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { ScaleRequest } from '../images/image-scale.ts';
import type { JpxBudget } from '../images/jpx-budget.ts';
import type { ImagePlane } from './draw-target.ts';
import { resolveColorSpace } from './color-space-parse.ts';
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
  readonly reducedTo?: ImageDimensions | undefined;
};

type MaskScaling = {
  readonly target: ScaleRequest | undefined;
  readonly fullGrid: ImageDimensions | undefined;
};

export function hasMatte(document: CosDocument, dictionary: PdfDictionary): boolean {
  const mask = document.resolve(dictionary.entries.get('SMask') ?? null);
  if (mask === null || typeof mask !== 'object' || mask.kind !== 'stream') return false;
  return mask.dictionary.entries.has('Matte');
}

export function readImageMasks(
  document: CosDocument,
  baseStream: PdfStream,
  dictionary: PdfDictionary,
  baseComponents: number,
  resources: PdfDictionary | undefined,
  budget: JpxBudget,
  scaling: MaskScaling,
): ImageMaskSet | undefined {
  const softEntry = dictionary.entries.get('SMask');
  if (softEntry !== undefined) {
    return readSoftMask(
      document,
      baseStream,
      softEntry,
      baseComponents,
      resources,
      budget,
      scaling,
    );
  }
  const maskEntry = dictionary.entries.get('Mask');
  if (maskEntry === undefined || isColorKey(document, maskEntry)) return undefined;
  return { ...readStencilMask(document, baseStream, maskEntry, budget), matte: undefined };
}

function isColorKey(document: CosDocument, entry: PdfObject): boolean {
  const value = document.resolve(entry);
  return value !== null && typeof value === 'object' && value.kind === 'array';
}

function readSoftMask(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
  baseComponents: number,
  resources: PdfDictionary | undefined,
  budget: JpxBudget,
  { target, fullGrid }: MaskScaling,
): ImageMaskSet {
  const stream = resolveMaskStream(document, baseStream, entry, '/SMask');
  rejectNestedMasks(document, stream, baseStream, '/SMask', ['SMask', 'Mask']);
  const dictionary = stream.dictionary;
  validateMaskSubtype(document, dictionary, '/SMask');
  if (isStencilImage(document, dictionary)) {
    throw new PdfError('/SMask no puede ser una máscara de imagen /ImageMask');
  }
  const size = readImageDimensions(document, dictionary, '/SMask');
  const sharesFullGrid = fullGrid?.width === size.width && fullGrid.height === size.height;
  const ownTarget = sharesFullGrid ? undefined : target;
  if (isJpxStream(document, dictionary)) {
    const source = readJpxSource(document, stream, DEVICE_GRAY, budget, ownTarget);
    const decode = dictionary.entries.has('ColorSpace')
      ? readDecodeArray(document, dictionary, [0, 1])
      : [0, 1];
    const rows = source.components(decode);
    const matte = readMatte(document, dictionary, baseComponents);
    const { width, height, sourceWidth, sourceHeight } = source;
    const reduced = width !== sourceWidth || height !== sourceHeight;
    const reducedTo = reduced ? { width, height } : undefined;
    return { width, height, rows: () => rows.rows(), problem: rows.problem, matte, reducedTo };
  }
  const colorSpaceObject = dictionary.entries.get('ColorSpace');
  if (colorSpaceObject === undefined) throw new PdfError('/SMask no tiene /ColorSpace');
  const colorSpace = resolveColorSpace(document, resources, colorSpaceObject);
  if (colorSpace.kind !== 'supported' || !isGray(colorSpace.space)) {
    throw new PdfError('/SMask debe usar el espacio de color DeviceGray');
  }
  const decode = readDecodeArray(document, dictionary, [0, 1]);
  const bitsPerComponent = readBitsPerComponent(document, dictionary);
  const rows = createComponentRows(
    document,
    stream,
    { ...size, components: 1, bitsPerComponent, decode },
    ownTarget,
  );
  const { width, height } = rows;
  const reduced = width !== size.width || height !== size.height;
  const matte = readMatte(document, dictionary, baseComponents);
  return {
    width,
    height,
    rows: () => clearRowsFrom(rows.rows(), rows.validRows, height),
    problem: rows.problem,
    matte,
    reducedTo: reduced ? { width, height } : undefined,
  };
}

function readStencilMask(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
  budget: JpxBudget,
): ImagePlane {
  const stream = resolveMaskStream(document, baseStream, entry, '/Mask');
  rejectNestedMasks(document, stream, baseStream, '/Mask', ['SMask']);
  const dictionary = stream.dictionary;
  validateMaskSubtype(document, dictionary, '/Mask');
  if (!isStencilImage(document, dictionary)) {
    throw new PdfError('/Mask debe ser un stream de imagen con /ImageMask true');
  }
  const size = readImageDimensions(document, dictionary, '/Mask');
  const stencil = readStencil(document, stream, size, '/Mask de imagen', budget);
  return stencil;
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

function rejectNestedMasks(
  document: CosDocument,
  stream: PdfStream,
  baseStream: PdfStream,
  label: string,
  keys: readonly string[],
): void {
  const dictionary = stream.dictionary;
  for (const key of keys) {
    const nested = dictionary.entries.get(key);
    if (nested === undefined) continue;
    let resolved: PdfObject;
    try {
      resolved = document.resolve(nested);
    } catch (error) {
      if (error instanceof PdfError) {
        throw new PdfError(`${label}: ciclo en las máscaras: ${error.message}`, undefined, {
          cause: error,
        });
      }
      throw error;
    }
    if (resolved === baseStream || resolved === stream) {
      throw new PdfError(`${label}: ciclo en las máscaras de imagen`);
    }
    throw new PdfError(`${label}: las máscaras compuestas no están admitidas`);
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
  const { kind } = withoutIccIdentity(space);
  return kind === 'gray' || kind === 'cal-gray';
}
