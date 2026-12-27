import type { CosDocument } from '../cos/document.ts';
import { type ColorSpace, withoutIccIdentity } from './color-space.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import { createComponentRows } from './image-component-rows.ts';
import {
  type ImageDimensions,
  readBitsPerComponent,
  readDecodeArray,
  readImageDimensions,
} from './image-fields.ts';
import { resampleRows } from './image-resample.ts';
import { isStencilImage, readStencil } from './image-stencil.ts';

const MAX_CHANNEL = 255;
const MASK_ENTRIES: readonly string[] = ['SMask', 'Mask'];

export type ImageMaskSet = ImageDimensions & {
  rows(): Iterator<Uint8Array>;
  readonly matte: readonly number[] | undefined;
};

type MaskPlane = ImageDimensions & {
  readonly rows: () => Iterator<Uint8Array>;
};

type SoftMask = MaskPlane & {
  readonly matte: readonly number[] | undefined;
};

export function readImageMasks(
  document: CosDocument,
  baseStream: PdfStream,
  dictionary: PdfDictionary,
  base: ImageDimensions,
  baseComponents: number,
  resources: PdfDictionary | undefined,
): ImageMaskSet | undefined {
  const softEntry = dictionary.entries.get('SMask');
  const maskEntry = dictionary.entries.get('Mask');
  const stencilEntry = isColorKey(document, maskEntry) ? undefined : maskEntry;
  const stencil =
    stencilEntry === undefined ? undefined : readStencilMask(document, baseStream, stencilEntry);
  const soft =
    softEntry === undefined
      ? undefined
      : readSoftMask(document, baseStream, softEntry, baseComponents, resources);
  const planes: MaskPlane[] = [];
  if (soft !== undefined) planes.push(soft);
  if (stencil !== undefined) planes.push(stencil);
  if (planes.length === 0) return undefined;
  const size = {
    width: Math.max(base.width, ...planes.map((plane) => plane.width)),
    height: Math.max(base.height, ...planes.map((plane) => plane.height)),
  };
  return {
    ...size,
    matte: soft?.matte,
    rows: () => createAlphaRows(size, soft, stencil),
  };
}

function isColorKey(document: CosDocument, entry: PdfObject | undefined): boolean {
  const value = document.resolve(entry ?? null);
  return value !== null && typeof value === 'object' && value.kind === 'array';
}

function readSoftMask(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
  baseComponents: number,
  resources: PdfDictionary | undefined,
): SoftMask {
  const stream = resolveMaskStream(document, baseStream, entry, '/SMask');
  rejectNestedMasks(document, stream, baseStream, '/SMask');
  const dictionary = stream.dictionary;
  validateMaskSubtype(document, dictionary, '/SMask');
  if (isStencilImage(document, dictionary)) {
    throw new PdfError('/SMask no puede ser una máscara de imagen /ImageMask');
  }
  const { width, height } = readImageDimensions(document, dictionary, '/SMask');
  const colorSpaceObject = dictionary.entries.get('ColorSpace');
  if (colorSpaceObject === undefined) throw new PdfError('/SMask no tiene /ColorSpace');
  const colorSpace = resolveColorSpace(document, resources, colorSpaceObject);
  if (colorSpace.kind !== 'supported' || !isGray(colorSpace.space)) {
    throw new PdfError('/SMask debe usar el espacio de color DeviceGray');
  }
  const decode = readDecodeArray(document, dictionary, [0, 1]);
  const bitsPerComponent = readBitsPerComponent(document, dictionary);
  const rows = createComponentRows(document, stream, {
    width,
    height,
    components: 1,
    bitsPerComponent,
    decode,
  });
  const matte = readMatte(document, dictionary, baseComponents);
  return { width, height, rows: () => rows.rows(), matte };
}

function readStencilMask(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
): MaskPlane {
  const stream = resolveMaskStream(document, baseStream, entry, '/Mask');
  rejectNestedMasks(document, stream, baseStream, '/Mask');
  const dictionary = stream.dictionary;
  validateMaskSubtype(document, dictionary, '/Mask');
  if (!isStencilImage(document, dictionary)) {
    throw new PdfError('/Mask debe ser un stream de imagen con /ImageMask true');
  }
  if (dictionary.entries.get('ColorSpace') !== undefined) {
    throw new PdfError('/Mask de imagen no puede tener /ColorSpace');
  }
  const size = readImageDimensions(document, dictionary, '/Mask');
  const stencil = readStencil(document, stream, size, '/Mask de imagen');
  return { ...size, rows: () => stencil.rows() };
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
): void {
  const dictionary = stream.dictionary;
  for (const key of MASK_ENTRIES) {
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

function readMatte(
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

function createAlphaRows(
  size: ImageDimensions,
  soft: MaskPlane | undefined,
  stencil: MaskPlane | undefined,
): Iterator<Uint8Array> {
  const resample = (plane: MaskPlane): Iterator<Uint8Array> =>
    resampleRows(plane.rows(), plane, size, 1, (length) => new Uint8Array(length));
  if (soft === undefined || stencil === undefined) {
    const plane = soft ?? stencil;
    if (plane === undefined) throw new PdfError('Máscara de imagen vacía');
    return resample(plane);
  }
  const softRows = resample(soft);
  const stencilRows = resample(stencil);
  return {
    next(): IteratorResult<Uint8Array> {
      const softNext = softRows.next();
      const stencilNext = stencilRows.next();
      if (softNext.done === true || stencilNext.done === true) {
        return { done: true, value: undefined };
      }
      const output = new Uint8Array(size.width);
      for (let x = 0; x < size.width; x++) {
        output[x] = Math.round(
          ((softNext.value[x] ?? 0) * (stencilNext.value[x] ?? 0)) / MAX_CHANNEL,
        );
      }
      return { done: false, value: output };
    },
  };
}

function isGray(space: ColorSpace): boolean {
  const { kind } = withoutIccIdentity(space);
  return kind === 'gray' || kind === 'cal-gray';
}
