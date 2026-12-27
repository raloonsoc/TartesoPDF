import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import { createJpxBudget } from '../images/jpx-budget.ts';
import { type ColorSpace, defaultDecode, withoutIccIdentity } from './color-space.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import type { DrawImage } from './draw-target.ts';
import { findColorKey, readColorKey } from './image-color-key.ts';
import { isJpxStream, readJpxSource } from './image-jpx.ts';
import { createConvertedRows } from './image-color-rows.ts';
import {
  type ComponentRows,
  createComponentRows,
  createSampleRows,
} from './image-component-rows.ts';
import { readBitsPerComponent, readDecodeArray, readImageDimensions } from './image-fields.ts';
import { type ImageMaskSet, readImageMasks, readStencilSoftMask } from './image-mask.ts';
import { isStencilImage, readStencil } from './image-stencil.ts';
import { hideMissingRows } from './missing-rows.ts';

const MAX_COMPONENT_VALUE = 255;
const CHANNELS = 3;
const RGBA_CHANNELS = 4;

type DeviceKind = 'gray' | 'rgb' | 'cmyk';

export type ImageHeader = {
  readonly width: number;
  readonly height: number;
};

export function findImageXObjectStream(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
): PdfStream {
  if (resources === undefined) throw new PdfError('La página no tiene recursos para el XObject');
  const xobjectsEntry = resources.entries.get('XObject');
  if (xobjectsEntry === undefined) throw new PdfError('No hay /XObject en los recursos');
  const xobjects = asDictionary(document.resolve(xobjectsEntry));
  if (xobjects === undefined) throw new PdfError('Se esperaba un diccionario en /XObject');
  const entry = xobjects.entries.get(name);
  if (entry === undefined) throw new PdfError(`No existe el XObject /${name} en los recursos`);
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'stream') {
    throw new PdfError(`El XObject /${name} no es un stream`);
  }
  return value;
}

export function readImageHeader(
  document: CosDocument,
  stream: PdfStream,
  name: string,
): ImageHeader {
  const dictionary = stream.dictionary;
  const subtypeObject = document.resolve(dictionary.entries.get('Subtype') ?? null);
  if (
    subtypeObject === null ||
    typeof subtypeObject !== 'object' ||
    subtypeObject.kind !== 'name' ||
    subtypeObject.value !== 'Image'
  ) {
    throw new PdfError(`El XObject /${name} no es una imagen`);
  }
  const dimensions = readImageDimensions(document, dictionary, `Imagen /${name}`);
  return dimensions;
}

export function createImageXObjectSource(
  document: CosDocument,
  stream: PdfStream,
  resources: PdfDictionary | undefined,
  name: string,
  budget = createJpxBudget((units) => document.chargeWork(units)),
): DrawImage {
  const dictionary = stream.dictionary;
  const base = readImageHeader(document, stream, name);
  if (isStencilImage(document, dictionary)) {
    const stencil = readStencil(document, stream, base, `La máscara de imagen /${name}`, budget);
    const { width, height } = stencil;
    const { mask: coverage, problem: maskProblem } = readStencilSoftMask(
      document,
      stream,
      resources,
      budget,
    );
    const problem = stencil.problem ?? maskProblem;
    return { width, height, coverage, format: 'stencil', problem, rows: () => stencil.rows() };
  }
  const isJpx = isJpxStream(document, dictionary);
  const declared = isJpx ? declaredSpace(document, dictionary, resources) : undefined;
  const jpx = isJpx ? readJpxSource(document, stream, declared, budget) : undefined;
  const size = jpx === undefined ? base : { width: jpx.width, height: jpx.height };
  const space = jpx?.space ?? requireSpace(document, dictionary, resources);
  const components = space.components;
  const bitsPerComponent = jpx?.bitsPerComponent ?? readBitsPerComponent(document, dictionary);
  const standard = defaultDecode(space, bitsPerComponent);
  const decode =
    isJpx && declared === undefined
      ? (jpx?.decode ?? standard)
      : readDecodeArray(document, dictionary, standard);
  const matteComponents = space.kind === 'indexed' ? space.base.components : components;
  const softMask = document.resolve(dictionary.entries.get('SMask') ?? null);
  const inBand = softMask === null ? jpx?.opacity(matteComponents) : undefined;
  const mask =
    inBand ?? readImageMasks(document, stream, dictionary, matteComponents, resources, budget);
  const sameGrid = mask?.width === size.width && mask.height === size.height;
  const masks = sameGrid ? mask : undefined;
  const coverage = sameGrid ? undefined : mask;
  const colorKey = inBand === undefined ? findColorKey(document, dictionary) : undefined;
  const device = colorKey === undefined ? deviceKind(space) : undefined;
  const layout = { ...size, components, bitsPerComponent };
  if (device === undefined) {
    const samples = jpx?.samples ?? createSampleRows(document, stream, layout);
    const bounds =
      colorKey === undefined
        ? undefined
        : readColorKey(document, colorKey, components, bitsPerComponent, samples.maxSample);
    const opaque = masks === undefined && bounds === undefined && space.kind !== 'none';
    return hideMissingRows(samples.validRows, {
      ...size,
      coverage,
      format: opaque ? 'rgb' : 'rgba-premultiplied',
      problem: samples.problem ?? mask?.problem,
      rows: () =>
        createConvertedRows(
          size.width,
          space,
          decode,
          samples.rows(),
          masks,
          samples.maxSample,
          bounds,
          {
            pixels: size.width * size.height,
            chargeWork: (units) => document.chargeWork(units),
          },
        ),
    });
  }
  const baseRows =
    jpx?.components(decode) ?? createComponentRows(document, stream, { ...layout, decode });
  if (masks === undefined) {
    return hideMissingRows(baseRows.validRows, {
      ...size,
      coverage,
      format: 'rgb',
      problem: baseRows.problem ?? mask?.problem,
      rows: () => createRgbRows(size.width, components, device, baseRows.rows()),
    });
  }
  return hideMissingRows(baseRows.validRows, {
    ...size,
    format: 'rgba-premultiplied',
    problem: baseRows.problem ?? mask?.problem,
    rows: () => createMaskedRows(size.width, components, device, baseRows, masks),
  });
}

function declaredSpace(
  document: CosDocument,
  dictionary: PdfDictionary,
  resources: PdfDictionary | undefined,
): ColorSpace | undefined {
  const object = dictionary.entries.get('ColorSpace');
  if (object === undefined) return undefined;
  const resolution = resolveColorSpace(document, resources, object);
  if (resolution.kind === 'unsupported') throw new PdfError(resolution.problem);
  if (resolution.kind === 'pattern') {
    throw new PdfError('El espacio /Pattern no se admite en imágenes');
  }
  return resolution.space;
}

function requireSpace(
  document: CosDocument,
  dictionary: PdfDictionary,
  resources: PdfDictionary | undefined,
): ColorSpace {
  const space = declaredSpace(document, dictionary, resources);
  if (space === undefined) throw new PdfError('La imagen no tiene /ColorSpace');
  return space;
}

function deviceKind(declared: ColorSpace): DeviceKind | undefined {
  const space = withoutIccIdentity(declared);
  if (space.kind === 'gray' || space.kind === 'rgb' || space.kind === 'cmyk') return space.kind;
  return undefined;
}

function createRgbRows(
  width: number,
  components: number,
  space: DeviceKind,
  rows: Iterator<Uint8Array>,
): Iterator<Uint8Array> {
  return {
    next(): IteratorResult<Uint8Array> {
      const next = rows.next();
      if (next.done) return { done: true, value: undefined };
      const row = next.value;
      if (row.length < width * components) {
        throw new ImageError('Una fila de imagen tiene menos componentes de los declarados');
      }
      const output = new Uint8Array(width * CHANNELS);
      for (let x = 0; x < width; x++) {
        const source = x * components;
        const destination = x * CHANNELS;
        if (space === 'gray') {
          const value = row[source] ?? 0;
          output[destination] = value;
          output[destination + 1] = value;
          output[destination + 2] = value;
          continue;
        }
        const red = (row[source] ?? 0) / MAX_COMPONENT_VALUE;
        const green = (row[source + 1] ?? 0) / MAX_COMPONENT_VALUE;
        const blue = (row[source + 2] ?? 0) / MAX_COMPONENT_VALUE;
        if (space === 'rgb') {
          output[destination] = toByte(red);
          output[destination + 1] = toByte(green);
          output[destination + 2] = toByte(blue);
          continue;
        }
        const black = (row[source + 3] ?? 0) / MAX_COMPONENT_VALUE;
        output[destination] = toByte(1 - Math.min(1, red + black));
        output[destination + 1] = toByte(1 - Math.min(1, green + black));
        output[destination + 2] = toByte(1 - Math.min(1, blue + black));
      }
      return { done: false, value: output };
    },
  };
}

function createMaskedRows(
  width: number,
  components: number,
  space: DeviceKind,
  baseRows: ComponentRows,
  masks: ImageMaskSet,
): Iterator<Uint8Array> {
  const base = baseRows.rows();
  const alpha = masks.rows();
  const matte = masks.matte;
  return {
    next(): IteratorResult<Uint8Array> {
      const baseNext = base.next();
      if (baseNext.done) return { done: true, value: undefined };
      const alphaNext = alpha.next();
      if (alphaNext.done === true) {
        throw new ImageError('La máscara de imagen termina antes que la imagen');
      }
      const row = baseNext.value;
      const alphaRow = alphaNext.value;
      if (row.length < width * components) {
        throw new ImageError('Una fila de imagen tiene menos componentes de los declarados');
      }
      if (alphaRow.length < width) {
        throw new ImageError('Una fila de máscara tiene menos píxeles de los declarados');
      }
      const output = new Uint8Array(width * RGBA_CHANNELS);
      for (let x = 0; x < width; x++) {
        const alphaByte = alphaRow[x] ?? 0;
        const alpha = alphaByte / MAX_COMPONENT_VALUE;
        const source = x * components;
        const destination = x * RGBA_CHANNELS;
        let red: number;
        let green: number;
        let blue: number;
        if (space === 'gray') {
          const level = normalizedComponent(row, source, 0, matte, alpha);
          red = level;
          green = level;
          blue = level;
        } else if (space === 'rgb') {
          red = normalizedComponent(row, source, 0, matte, alpha);
          green = normalizedComponent(row, source, 1, matte, alpha);
          blue = normalizedComponent(row, source, 2, matte, alpha);
        } else {
          const cyan = normalizedComponent(row, source, 0, matte, alpha);
          const magenta = normalizedComponent(row, source, 1, matte, alpha);
          const yellow = normalizedComponent(row, source, 2, matte, alpha);
          const black = normalizedComponent(row, source, 3, matte, alpha);
          red = 1 - Math.min(1, cyan + black);
          green = 1 - Math.min(1, magenta + black);
          blue = 1 - Math.min(1, yellow + black);
        }
        output[destination] = toByte(red * alpha);
        output[destination + 1] = toByte(green * alpha);
        output[destination + 2] = toByte(blue * alpha);
        output[destination + 3] = alphaByte;
      }
      return { done: false, value: output };
    },
  };
}

function normalizedComponent(
  row: Uint8Array,
  source: number,
  component: number,
  matte: readonly number[] | undefined,
  alpha: number,
): number {
  const stored = (row[source + component] ?? 0) / MAX_COMPONENT_VALUE;
  if (matte === undefined) return stored;
  if (alpha <= 0) return 0;
  return clamp01((stored - (1 - alpha) * (matte[component] ?? 0)) / alpha);
}

function toByte(value: number): number {
  return Math.round(clamp01(value) * MAX_COMPONENT_VALUE);
}

function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}
