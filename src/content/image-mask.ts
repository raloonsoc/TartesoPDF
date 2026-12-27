import type { CosDocument } from '../cos/document.ts';
import { type ColorSpace, withoutIccIdentity } from './color-space.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { unpackSamples } from '../images/samples.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import { createComponentRows, type ComponentRows } from './image-component-rows.ts';
import { readBitsPerComponent, readDecodeArray, readImageDimensions } from './image-fields.ts';

const MAX_CHANNEL = 255;
const STENCIL_BITS = 1;
const STENCIL_COMPONENTS = 1;
const BITS_PER_MASK = 1;
const MASK_ENTRIES: readonly string[] = ['SMask', 'Mask'];

export type ImageMaskSet = {
  rows(): Iterator<Uint8Array>;
  readonly matte: readonly number[] | undefined;
};

type SoftMask = {
  readonly rows: ComponentRows;
  readonly matte: readonly number[] | undefined;
};

export function readImageMasks(
  document: CosDocument,
  baseStream: PdfStream,
  dictionary: PdfDictionary,
  width: number,
  height: number,
  baseComponents: number,
  resources: PdfDictionary | undefined,
): ImageMaskSet | undefined {
  const softEntry = dictionary.entries.get('SMask');
  const stencilEntry = dictionary.entries.get('Mask');
  if (softEntry === undefined && stencilEntry === undefined) return undefined;
  let soft: SoftMask | undefined;
  let stencil: ComponentRows | undefined;
  if (stencilEntry !== undefined) {
    stencil = readStencilMask(document, baseStream, stencilEntry, width, height);
  }
  if (softEntry !== undefined) {
    soft = readSoftMask(document, baseStream, softEntry, width, height, baseComponents, resources);
  }
  return {
    matte: soft?.matte,
    rows: () => createAlphaRows(width, soft?.rows.rows(), stencil?.rows()),
  };
}

function readSoftMask(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
  width: number,
  height: number,
  baseComponents: number,
  resources: PdfDictionary | undefined,
): SoftMask {
  const stream = resolveMaskStream(document, baseStream, entry, '/SMask');
  rejectNestedMasks(document, stream, baseStream, '/SMask');
  const dictionary = stream.dictionary;
  validateMaskSubtype(document, dictionary, '/SMask');
  if (isTrue(document, dictionary.entries.get('ImageMask'))) {
    throw new PdfError('/SMask no puede ser una máscara de imagen /ImageMask');
  }
  verifyMaskDimensions(document, dictionary, width, height, '/SMask');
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
  return { rows, matte };
}

function readStencilMask(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
  width: number,
  height: number,
): ComponentRows {
  const stream = resolveMaskStream(document, baseStream, entry, '/Mask');
  rejectNestedMasks(document, stream, baseStream, '/Mask');
  const dictionary = stream.dictionary;
  validateMaskSubtype(document, dictionary, '/Mask');
  if (!isTrue(document, dictionary.entries.get('ImageMask'))) {
    throw new PdfError('/Mask debe ser un stream de imagen con /ImageMask true');
  }
  if (dictionary.entries.get('ColorSpace') !== undefined) {
    throw new PdfError('/Mask de imagen no puede tener /ColorSpace');
  }
  verifyMaskDimensions(document, dictionary, width, height, '/Mask');
  const bitsEntry = dictionary.entries.get('BitsPerComponent');
  if (bitsEntry !== undefined) {
    const bits = document.resolve(bitsEntry);
    if (bits !== BITS_PER_MASK) {
      throw new PdfError('/Mask de imagen debe tener /BitsPerComponent 1');
    }
  }
  const decode = readStencilDecode(document, dictionary);
  const streamData = document.readImageStream(stream);
  if (streamData.kind === 'dct') {
    throw new PdfError('/Mask de imagen con DCTDecode no está admitida');
  }
  const samples = unpackSamples(streamData.data, {
    width,
    height,
    bitsPerComponent: STENCIL_BITS,
    components: STENCIL_COMPONENTS,
    decode,
  });
  return {
    rows: () => invertRows(samples.rows(), width),
  };
}

function readStencilDecode(document: CosDocument, dictionary: PdfDictionary): [number, number] {
  const entry = dictionary.entries.get('Decode');
  if (entry === undefined) return [0, 1];
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError('Se esperaba un array en /Decode de la máscara');
  }
  if (value.items.length !== 2) {
    throw new PdfError('/Decode de la máscara debe tener dos entradas');
  }
  const first = document.resolve(value.items[0] ?? null);
  const second = document.resolve(value.items[1] ?? null);
  if (typeof first !== 'number' || typeof second !== 'number') {
    throw new PdfError('/Decode de la máscara contiene valores no numéricos');
  }
  if (first === 0 && second === 1) return [0, 1];
  if (first === 1 && second === 0) return [1, 0];
  throw new PdfError('/Decode de la máscara debe ser [0 1] o [1 0]');
}

function resolveMaskStream(
  document: CosDocument,
  baseStream: PdfStream,
  entry: PdfObject,
  label: string,
): PdfStream {
  const resolved = document.resolve(entry);
  if (resolved !== null && typeof resolved === 'object' && resolved.kind === 'array') {
    throw new PdfError(`${label}: la máscara por rango de color no está admitida`);
  }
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

function verifyMaskDimensions(
  document: CosDocument,
  dictionary: PdfDictionary,
  width: number,
  height: number,
  label: string,
): void {
  const mask = readImageDimensions(document, dictionary, label);
  if (mask.width !== width || mask.height !== height) {
    throw new PdfError(
      `${label}: las dimensiones ${mask.width} × ${mask.height} no coinciden con la imagen ${width} × ${height}`,
    );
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
  width: number,
  softRows: Iterator<Uint8Array> | undefined,
  stencilRows: Iterator<Uint8Array> | undefined,
): Iterator<Uint8Array> {
  if (softRows === undefined && stencilRows === undefined) {
    throw new PdfError('Máscara de imagen vacía');
  }
  if (softRows === undefined && stencilRows !== undefined) return stencilRows;
  if (stencilRows === undefined && softRows !== undefined) return softRows;
  return {
    next(): IteratorResult<Uint8Array> {
      const soft = softRows?.next();
      const stencil = stencilRows?.next();
      if (soft?.done === true || stencil?.done === true) {
        return { done: true, value: undefined };
      }
      const softRow = soft?.value;
      const stencilRow = stencil?.value;
      if (softRow === undefined || stencilRow === undefined) {
        throw new PdfError('Una máscara de imagen termina antes que la otra');
      }
      const output = new Uint8Array(width);
      for (let x = 0; x < width; x++) {
        output[x] = Math.round(((softRow[x] ?? 0) * (stencilRow[x] ?? 0)) / MAX_CHANNEL);
      }
      return { done: false, value: output };
    },
  };
}

function invertRows(rows: Iterator<Uint8Array>, width: number): Iterator<Uint8Array> {
  return {
    next(): IteratorResult<Uint8Array> {
      const next = rows.next();
      if (next.done) return { done: true, value: undefined };
      if (next.value.length < width) {
        throw new PdfError('Una fila de máscara tiene menos píxeles de los declarados');
      }
      const output = new Uint8Array(width);
      for (let x = 0; x < width; x++) {
        output[x] = MAX_CHANNEL - (next.value[x] ?? 0);
      }
      return { done: false, value: output };
    },
  };
}

function isGray(space: ColorSpace): boolean {
  const { kind } = withoutIccIdentity(space);
  return kind === 'gray' || kind === 'cal-gray';
}

function isTrue(document: CosDocument, entry: PdfObject | undefined): boolean {
  if (entry === undefined) return false;
  return document.resolve(entry) === true;
}
